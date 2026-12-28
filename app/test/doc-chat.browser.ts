import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect, type Locator } from "@playwright/test";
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
  otherId,
  question,
  savedId,
} from "./doc-chat-fixture.ts";

test("a linked deal supplies the display casing in the selected chat's titles", async (t) => {
  const record = "Example Practice Relocation";
  const chat = { ...conversation, title: "Example practice relocation · Compare options" };
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [chat], next_before: null });
        case detailPath:
          return Response.json({
            conversation: chat,
            turns: [{ ...answeredTurn, idempotency_key: id, context: { kind: "deal", id: otherId } }],
          });
        case `/api/engine/deals/${otherId}`:
          return Response.json({ name: record });
        default:
          return Response.json({}, { status: 404 });
      }
    },
    undefined,
    { viewport: { width: 1440, height: 900 } },
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.locator(".doc-chat__chat-record")).toHaveText(record);
  await expect(page.locator(".doc-chat__title-lead")).toHaveText(record);
});

test("On a computer a record chat's row shows its whole topic above the record", async (t) => {
  const record = "Example Practice · North Office";
  const topic = "Compare the renewal options";
  const title = `${record} · ${topic}`;
  const plainTitle =
    "Review the renewal options and compare the signed estimates before the next meeting with the practice team";
  const shortPlainTitle = "Check rent";
  const shortPlainId = "00000000-0000-4000-8000-000000000099";
  const recordChat = { ...conversation, title };
  const turn = {
    ...answeredTurn,
    idempotency_key: id,
    answer: { ...answeredTurn.answer, text: "- Check the notice date.\n- Compare the renewal estimates." },
  };
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({
            conversations: [
              recordChat,
              { ...conversation, id: otherId, title: plainTitle },
              { ...conversation, id: shortPlainId, title: shortPlainTitle },
            ],
            next_before: null,
          });
        case detailPath:
          return Response.json({ conversation: recordChat, turns: [turn] });
        default:
          return Response.json({}, { status: 404 });
      }
    },
    undefined,
    { viewport: { width: 1440, height: 900 }, hasTouch: false },
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const row = page.locator(".doc-chat__chat-row").filter({ hasText: title });
  const recordLabel = row.locator(".doc-chat__chat-record");
  const topicLabel = row.locator(".doc-chat__chat-topic");
  await expect(recordLabel).toHaveText(record);
  await expect(topicLabel).toHaveText(topic);
  assert.equal(await row.locator(".doc-chat__chat-name").textContent(), title);
  // Owner ruling 2026-12-12: the open chat is a fill and a heavier name, with no resting ring.
  const selected = row.locator(".v2-row.is-selected");
  await page.mouse.move(0, 0);
  await expect(selected).toHaveCSS("box-shadow", "none");
  await expect(selected).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(row.locator(".doc-chat__chat-name")).toHaveCSS("font-weight", "600");
  await page.keyboard.press("Shift");
  await selected.focus();
  await expect(selected).toHaveCSS("outline-style", "solid");
  await selected.blur();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const labels = await row.evaluate((element) => {
    const box = (selector: string) => {
      const child = element.querySelector(selector);
      if (!child) throw Error(`Missing ${selector}`);
      return child.getBoundingClientRect();
    };
    return {
      row: box(".v2-row"),
      record: box(".doc-chat__chat-record"),
      topic: box(".doc-chat__chat-topic"),
      time: box("time"),
      menu: box(".doc-chat__row-menu svg"),
    };
  });
  assert.ok(
    labels.topic.bottom <= labels.record.top && labels.record.right > labels.time.right,
    JSON.stringify(labels),
  );
  assert.ok(labels.record.right >= labels.menu.left, "the record spans the menu column");
  assert.ok(Math.abs(labels.record.left - labels.topic.left) <= 0.5);
  assert.ok(Math.abs(labels.topic.top - labels.time.top) <= 0.5);
  const topicFirstLineCenter = labels.topic.top + labels.time.height / 2;
  const menuCenter = labels.menu.top + labels.menu.height / 2;
  assert.ok(Math.abs(topicFirstLineCenter - menuCenter) <= 2);
  assert.ok(labels.row.height <= 68);
  assert.ok(Math.abs(labels.topic.top - labels.row.top - (labels.row.bottom - labels.record.bottom)) <= 0.5);
  assert.ok(await topicLabel.evaluate((node) => node.scrollHeight <= node.clientHeight));
  const checkPlainRows = async (viewport: { width: number; height: number }) => {
    await page.setViewportSize(viewport);
    const result = await page.evaluate((longTitle) => {
      const rows = [...document.querySelectorAll(".doc-chat__chat-row")].filter(
        (item) => !item.querySelector(".doc-chat__chat-record"),
      );
      const titles = rows
        .filter((item) => !item.querySelector(".v2-row.is-selected"))
        .map((item) => {
          const name = item.querySelector(".doc-chat__chat-name");
          if (!name) throw Error("Missing plain chat name");
          const style = getComputedStyle(name);
          return {
            text: name.textContent ?? "",
            whiteSpace: style.whiteSpace,
            textOverflow: style.textOverflow,
            oneLine: Math.abs(name.clientHeight - parseFloat(style.lineHeight)) <= 0.5,
            clipped: name.scrollWidth > name.clientWidth,
          };
        });
      const heights = rows.map((item) => item.getBoundingClientRect().height);
      const longRow = titles.find((item) => item.text === longTitle);
      return { titles, heights, longClipped: longRow?.clipped ?? false };
    }, plainTitle);
    assert.ok(result.titles.length >= 2, JSON.stringify(result));
    for (const item of result.titles) {
      assert.equal(item.whiteSpace, "nowrap", JSON.stringify(item));
      assert.equal(item.textOverflow, "ellipsis", JSON.stringify(item));
      assert.equal(item.oneLine, true, JSON.stringify(item));
    }
    assert.equal(result.longClipped, true, JSON.stringify(result));
    const [firstHeight] = result.heights;
    assert.ok(firstHeight !== undefined && result.heights.every((height) => Math.abs(height - firstHeight) <= 0.5));
  };
  await checkPlainRows({ width: 1440, height: 900 });
  await expect(page.locator(".doc-chat__answer > ul")).toHaveCSS("list-style-type", "disc");
  const edit = page.getByRole("button", { name: "Edit from here" });
  const delta = await edit.evaluate((button) => {
    const question = button.parentElement?.querySelector(".doc-chat__question");
    if (!question) throw Error("Missing the question");
    const text = document.createRange();
    text.selectNodeContents(button);
    return text.getBoundingClientRect().right - question.getBoundingClientRect().right;
  });
  assert.ok(Math.abs(delta) <= 0.5, `the edit label meets the question edge: ${delta}px`);
  await checkPlainRows({ width: 1280, height: 640 });
});

test("On a phone Edit from here meets the question edge with a full tap target", async (t) => {
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] });
        default:
          return Response.json({}, { status: 404 });
      }
    },
    undefined,
    { viewport: { width: 390, height: 844 }, hasTouch: true },
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const edit = page.getByRole("button", { name: "Edit from here" });
  const rhythm = await edit.evaluate((button) => {
    const question = button.parentElement?.querySelector(".doc-chat__question")?.getBoundingClientRect();
    const doc = button.nextElementSibling?.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(button);
    const label = text.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    if (!question || !doc) throw Error("Missing the turn");
    return {
      edge: label.right - question.right,
      above: box.top - question.bottom,
      below: doc.top - box.bottom,
      height: box.height,
      gapAbove: label.top - question.bottom,
    };
  });
  assert.ok(Math.abs(rhythm.edge) <= 0.5, JSON.stringify(rhythm));
  assert.ok(rhythm.above >= -0.5 && rhythm.below >= -0.5, JSON.stringify(rhythm));
  assert.ok(rhythm.height >= 44, "Edit from here keeps a full tap target");
  assert.ok(rhythm.gapAbove <= 16, JSON.stringify(rhythm));
});

for (const path of ["list", "detail"] as const) {
  test(`A malformed 200 from the Doc chat ${path} offers a load retry`, async (t) => {
    let malformed = true;
    const { page, origin } = await docChatFixture(t, (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: malformed && path === "list" ? 1 : null });
        case `/api/engine/doc/conversations/${id}`:
          return Response.json({ conversation: malformed ? null : conversation, turns: [] });
        default:
          return Response.json({}, { status: 404 });
      }
    });
    await page.goto(`${origin}/doc-chats?mode=live${path === "detail" ? `&chat=${id}` : ""}`);
    await expect(page.locator("#main").getByRole("status")).toHaveText("Chats couldn’t be loaded.");
    malformed = false;
    await page.getByRole("button", { name: "Retry loading" }).click();
    await expect(page.getByLabel("Question for Doc")).toBeEnabled();
    await page.getByRole("button", { name: "Recent chats", exact: true }).click();
    await expect(page.getByRole("link", { name: question })).toBeVisible();
  });
}

for (const scenario of ["send", "retry", "send with an empty conversation ID"] as const) {
  test(`A malformed 200 from Doc ${scenario} keeps the question and offers a send retry`, async (t) => {
    const asks: unknown[] = [];
    const malformedAttempt = scenario === "retry" ? 2 : 1;
    const emptyId = scenario === "send with an empty conversation ID";
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: emptyId ? [conversation] : [], next_before: null });
        case `/api/engine/doc/conversations/${id}`:
          return Response.json({ conversation, turns: [] });
        case "/api/engine/doc/turns": {
          const ask: unknown = await request.json();
          asks.push(ask);
          assert.ok(ask && typeof ask === "object" && "idempotency_key" in ask);
          if (asks.length < malformedAttempt) return Response.json({}, { status: 503 });
          const malformed = asks.length === malformedAttempt;
          return Response.json({
            conversation_id: malformed && emptyId ? "" : id,
            turn: {
              ...answeredTurn,
              position: malformed && !emptyId ? 0 : 1,
              idempotency_key: ask.idempotency_key,
            },
          });
        }
        default:
          return Response.json({}, { status: 404 });
      }
    });
    const chatUrl = `${origin}/doc-chats?mode=live${emptyId ? `&chat=${id}` : ""}`;
    await page.goto(chatUrl);
    const composer = page.getByLabel("Question for Doc");
    const status = page.locator("#main").getByRole("status");
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await composer.fill(question);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    if (scenario === "retry") {
      await expect(status).toHaveText("The question couldn’t be sent. Try again.");
      await retry.click();
    }
    await expect(status).toHaveText("The question couldn’t be sent. Try again.");
    await expect(composer).toHaveValue(question);
    await expect(page).toHaveURL(chatUrl);
    await retry.click();
    await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
    assert.equal(asks.length, malformedAttempt + 1);
    for (const ask of asks) assert.deepEqual(ask, asks[0]);
  });
}

test("Ask Doc opens saved turns, retries the first ask with its original payload, and clears on account change", async (t) => {
  const payloads: unknown[] = [];
  let actor = "joe";
  let state = "queued";
  let firstKey = "";
  let malformed = false;
  const first = () => ({
    ...answeredTurn,
    idempotency_key: firstKey,
    state,
    waiting_reason: state === "queued" ? "Doc isn't set up on your Mac yet." : null,
    answer: state === "answered" ? answeredTurn.answer : null,
  });
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations")
        return Response.json({ conversations: firstKey && actor === "joe" ? [conversation] : [], next_before: null });
      if (path === `/api/engine/doc/conversations/${id}`)
        return actor === "joe"
          ? Response.json(malformed ? { conversation } : { conversation, turns: [first()] })
          : Response.json({}, { status: 404 });
      if (path !== "/api/engine/doc/turns") return Response.json({}, { status: 404 });
      assert.equal(new URL(request.url).searchParams.get("knowledge_draft"), "1");
      assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
      const ask: unknown = await request.json();
      payloads.push(ask);
      assert.ok(ask && typeof ask === "object" && "idempotency_key" in ask && typeof ask.idempotency_key === "string");
      if (!firstKey) firstKey = ask.idempotency_key;
      if (payloads.length < 3) return Response.json({ conversation_id: id, turn: first() }, { status: 202 });
      return Response.json(
        {
          conversation_id: id,
          turn: {
            ...answeredTurn,
            id: "00000000-0000-4000-8000-000000000003",
            position: 2,
            question: "Any follow-ups?",
            state: "working",
            idempotency_key: ask.idempotency_key,
            context: null,
            answer: null,
            waiting_reason: null,
          },
        },
        { status: 202 },
      );
    },
    () => actor,
  );
  await page.clock.install();
  const evalViolations: string[] = [];
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      if (event.blockedURI === "eval") console.error("Doc chat attempted to evaluate JavaScript");
    });
  });
  page.on("console", (message) => {
    if (message.text() === "Doc chat attempted to evaluate JavaScript") evalViolations.push(message.text());
  });
  const live = await docSocket(page);
  const navigation = await page.goto(`${origin}/doc-chats?mode=live`);
  assert.match(navigation?.headers()["content-security-policy"] ?? "", /script-src 'self'/);
  const composer = page.getByLabel("Question for Doc");
  await expect(composer).toBeEnabled();
  await composer.fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Doc isn't set up on your Mac yet.")).toBeVisible();
  assert.match(page.url(), /[?&]chat=/);
  await page.reload();
  await expect(page.getByText("Doc isn't set up on your Mac yet.")).toBeVisible();
  malformed = true;
  await page.reload();
  await expect(page.getByText("Chats couldn’t be loaded.")).toBeVisible();
  malformed = false;
  await page.getByRole("button", { name: "Retry loading" }).click();
  await expect(page.getByText("Doc isn't set up on your Mac yet.")).toBeVisible();
  await page.getByRole("link", { name: "New chat" }).click();
  state = "failed";
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await page.getByRole("link", { name: question }).click();
  await expect(page.getByText("Doc couldn’t answer.")).toBeVisible();
  state = "queued";
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("Doc isn't set up on your Mac yet.")).toBeVisible();
  assert.deepEqual(payloads[1], payloads[0]);
  state = "answered";
  await live.notice();
  await expect(page.getByText("One example deal is open.")).toBeVisible();
  await composer.fill("Any follow-ups?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  assert.deepEqual(payloads[2], {
    question: "Any follow-ups?",
    idempotency_key: Reflect.get(Object(payloads[2]), "idempotency_key"),
    conversation_id: id,
  });
  await composer.fill("An unsent follow-up");
  actor = "dell";
  await live.notice();
  await expect(page).toHaveURL(`${origin}/public-shell/session-ended.html`);
  await expect(page.getByText(question, { exact: true })).toHaveCount(0);
  await expect(page.getByText("One example deal is open.")).toHaveCount(0);
  await expect(composer).toHaveCount(0);
  const foreign = await page.request.get(`${origin}/api/engine/doc/conversations/${id}`);
  assert.equal(foreign.status(), 404);
  assert.deepEqual(evalViolations, []);
});

for (const storageBlocked of [false, true]) {
  test(`Ask Doc question drafts ${storageBlocked ? "are optional when storage is blocked" : "survive reload until sent or the session ends"}`, async (t) => {
    let actor = "joe";
    const errors: Error[] = [];
    const { page, origin } = await docChatFixture(
      t,
      async (request) => {
        switch (new URL(request.url).pathname) {
          case "/api/engine/doc/conversations":
            return Response.json({ conversations: [conversation], next_before: null });
          case detailPath:
            return Response.json({ conversation, turns: [] });
          case "/api/engine/doc/turns": {
            const { idempotency_key } = await request.json();
            return Response.json({ conversation_id: id, turn: { ...answeredTurn, idempotency_key } });
          }
          default:
            return new Response(null, { status: 404 });
        }
      },
      () => actor,
    );
    if (storageBlocked) {
      await page.addInitScript(() => {
        for (const name of ["localStorage", "sessionStorage"]) {
          Object.defineProperty(window, name, {
            get() {
              throw new DOMException("Storage blocked", "SecurityError");
            },
          });
        }
      });
    }
    page.on("pageerror", (error) => errors.push(error));
    const start = `${origin}/doc-chats?mode=live`;
    const chat = `${start}&chat=${id}`;
    const composer = page.getByLabel("Question for Doc");
    await page.goto(chat);
    await composer.fill(question);
    await page.reload();
    await expect(composer).toBeEnabled();
    await expect(composer).toHaveValue(storageBlocked ? "" : question);
    if (storageBlocked) {
      await composer.fill(question);
    } else {
      await page.goto(start);
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue("");
      await page.getByRole("button", { name: "Recent chats", exact: true }).click();
      await page.getByRole("link", { name: question }).click();
      await expect(composer).toHaveValue(question);
    }
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
    await page.reload();
    await expect(composer).toBeEnabled();
    await expect(composer).toHaveValue("");

    if (!storageBlocked) {
      await composer.fill("Draft before account change");
      await page.goto(start);
      await composer.fill("Unsent first question");
      await page.reload();
      await expect(composer).toHaveValue("Unsent first question");
      // Retire the old document before the fixture starts answering as the next partner.
      await page.goto("about:blank");
      actor = "dell";
      await page.goto(start, { waitUntil: "commit" });
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue("");
      await page.goto(chat);
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue("");
      await composer.fill("Draft before sign-out");
    }
    await page.evaluate(async () => {
      const { privateSession } = await import(String("/js/ui-private-session.generated.js"));
      privateSession().revoke("signed-out");
    });
    await expect(page).toHaveURL(`${origin}/public-shell/session-ended.html`);
    await page.goto(chat);
    await expect(composer).toBeEnabled();
    await expect(composer).toHaveValue("");
    if (!storageBlocked) {
      // Leave the old account’s document before it can replace the next navigation with a session reload.
      await page.goto("about:blank");
      actor = "joe";
      await page.goto(chat, { waitUntil: "commit" });
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue("");
      await page.goto(start);
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue("");
    }
    assert.deepEqual(errors, []);
  });
}

const otherConversation = { id: otherId, title: "Who is the example contact?", created_at };
const firstDraft = "Which example deals are still open this month?";
const otherDraft = "Who is the example contact at the north campus?";

async function questionDraftFixture(
  t: TestContext,
  conversations: { id: string; title: string; created_at: string }[] = [conversation],
) {
  return docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations") return Response.json({ conversations, next_before: null });
    const detail = conversations.find((row) => path === `/api/engine/doc/conversations/${row.id}`);
    if (detail) return Response.json({ conversation: detail, turns: [] });
    if (path === "/api/engine/doc/turns") {
      const { question: asked, idempotency_key, conversation_id } = await request.json();
      const chat = conversations.find((row) => row.id === conversation_id) ?? conversation;
      return Response.json({
        conversation_id: chat.id,
        turn: { ...answeredTurn, id: chat.id, question: asked, idempotency_key },
      });
    }
    return new Response(null, { status: 404 });
  });
}

const questionPdf = { name: "Example.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 example") };
const questionPhoto = {
  name: "Example.png",
  mimeType: "image/png",
  buffer: Buffer.from("89504e470d0a1a0a", "hex"),
};

test("Doc sends only the selected question files and asks for fresh uploads after a lost claim", async (t) => {
  const asks: {
    ask: { question: string; idempotency_key: string; conversation_id?: string };
    files: [string, string, Buffer][];
    multipart: boolean;
  }[] = [];
  let uploadedTurn: (Omit<typeof answeredTurn, "answer"> & { answer: null; idempotency_key: string }) | undefined;
  let loseReceipt = true;
  let claimLost = false;
  let engineReportsFiles = false;
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations") return Response.json({ conversations: [], next_before: null });
    if (path === `/api/engine/doc/conversations/${id}`)
      return Response.json({
        conversation,
        turns: uploadedTurn
          ? [
              {
                ...uploadedTurn,
                state: claimLost ? "failed" : "waiting",
                ...(engineReportsFiles && { has_question_files: true }),
              },
            ]
          : [],
      });
    if (path !== "/api/engine/doc/turns") return new Response(null, { status: 404 });
    const type = request.headers.get("content-type");
    const form = type?.startsWith("multipart/form-data") ? await request.formData() : undefined;
    const askPart = form?.get("ask");
    const ask = form ? JSON.parse(typeof askPart === "string" ? askPart : "null") : await request.json();
    const files = await Promise.all(
      (form?.getAll("files") ?? []).map(async (file) => {
        assert.ok(file instanceof File);
        return [file.name, file.type, Buffer.from(await file.arrayBuffer())] satisfies [string, string, Buffer];
      }),
    );
    asks.push({ ask, files, multipart: !!form });
    if (form && loseReceipt) {
      loseReceipt = false;
      return Response.json({}, { status: 503 });
    }
    const turn = {
      ...answeredTurn,
      id: form ? answeredTurn.id : otherId,
      position: form ? 1 : 2,
      question: ask.question,
      idempotency_key: ask.idempotency_key,
      state: form ? "waiting" : "answered",
      answer: form ? null : answeredTurn.answer,
    };
    if (form) uploadedTurn = { ...turn, answer: null };
    return Response.json({ conversation_id: id, turn }, { status: 202 });
  });
  await page.clock.install();
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live`);
  const field = page.getByLabel("Question for Doc");
  const send = page.getByRole("button", { name: "Send", exact: true });
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  const guidance = page.getByText("Doc couldn’t finish this question. Attach the files again and send a new question.");
  await field.fill("Read the example photo");
  await field.evaluate((node) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["%PDF-1.7 example"], "Example.pdf", { type: "application/pdf" }));
    node.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  });
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Attach files" }).click(),
  ]);
  await picker.setFiles(questionPhoto);
  await expect(page.getByText(questionPdf.name, { exact: true })).toBeVisible();
  await expect(page.getByText(questionPhoto.name, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: `Remove ${questionPdf.name}` }).click();
  await send.click();
  const photo = page.getByRole("button", { name: `Remove ${questionPhoto.name}` });
  await expect(photo).toBeVisible();
  await retry.click();
  await expect(page.getByText("Sends when Doc finishes")).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  claimLost = true;
  await live.notice();
  await expect(guidance).toBeVisible();
  await expect(photo).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  assert.deepEqual(asks[1], asks[0]);
  assert.deepEqual(asks[0], {
    ask: { question: "Read the example photo", idempotency_key: asks[0]?.ask.idempotency_key },
    files: [[questionPhoto.name, questionPhoto.mimeType, questionPhoto.buffer]],
    multipart: true,
  });
  assert.match(asks[0]?.ask.idempotency_key ?? "", /^[a-f0-9-]{36}$/);
  engineReportsFiles = true;
  await page.reload();
  await expect(guidance).toBeVisible();
  await expect(retry).toHaveCount(0);
  await field.fill("A fresh example question");
  await send.click();
  await expect(field).toHaveValue("");
  assert.deepEqual(asks[2], {
    ask: { question: "A fresh example question", idempotency_key: asks[2]?.ask.idempotency_key, conversation_id: id },
    files: [],
    multipart: false,
  });
  assert.notEqual(asks[2]?.ask.idempotency_key, asks[0]?.ask.idempotency_key);
});

test("Doc explains question file limits and keeps chips available after upload refusals", async (t) => {
  const refusals = [
    [422, "unsupported_file"],
    [422, "too_large"],
    [413, "too_large"],
    [409, "key_reuse"],
  ] as const;
  const keys: string[] = [];
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations") return Response.json({ conversations: [], next_before: null });
    if (path !== "/api/engine/doc/turns") return new Response(null, { status: 404 });
    const form = await request.formData();
    keys.push(JSON.parse(String(form.get("ask"))).idempotency_key);
    const refusal = refusals[keys.length - 1];
    assert.ok(refusal);
    return Response.json({ error: refusal[1] }, { status: refusal[0] });
  });
  await page.goto(`${origin}/doc-chats?mode=live`);
  const field = page.getByLabel("Question for Doc");
  const input = page.getByLabel("Choose question files");
  const send = page.getByRole("button", { name: "Send", exact: true });
  const remove = page.getByRole("button", { name: `Remove ${questionPdf.name}` });
  const sizeMessage = "Choose files that total 5 MB or less.";
  await field.fill("Read the example PDF");
  await input.setInputFiles({ ...questionPdf, name: "Example.txt", mimeType: "text/plain" });
  await expect(page.getByText("Choose a PDF, JPEG, PNG or WebP file.")).toBeVisible();
  await input.setInputFiles(
    Array.from({ length: 5 }, (_, index) => ({ ...questionPdf, name: `Example ${index}.pdf` })),
  );
  await expect(page.getByText("Attach up to four files.")).toBeVisible();
  await input.setInputFiles([questionPdf, { ...questionPhoto, buffer: Buffer.alloc(5_000_000) }]);
  await expect(page.getByText(sizeMessage)).toBeVisible();
  await expect(remove).toHaveCount(0);
  assert.equal(keys.length, 0);
  await input.setInputFiles(questionPdf);
  for (const message of [
    "Doc couldn’t read one of these files. Remove it and choose a valid PDF, JPEG, PNG or WebP.",
    sizeMessage,
    sizeMessage,
    "This upload was already used for a different question. Send again to start a new attempt.",
  ]) {
    await send.click();
    await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
    await expect(remove).toBeEnabled();
    await expect(field).toHaveValue("Read the example PDF");
  }
  assert.equal(keys.length, refusals.length);
  assert.equal(new Set(keys).size, refusals.length);
  await remove.click();
  await expect(remove).toHaveCount(0);
});

test("A half-typed Doc question comes back after a reload, with the cursor at the end", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  const composer = page.getByLabel("Question for Doc");
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await composer.fill(firstDraft);
  await page.reload();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue(firstDraft);
  await expect(composer).toBeFocused();
  assert.equal(await composer.evaluate((box: HTMLTextAreaElement) => box.selectionStart), firstDraft.length);
  assert.equal(await composer.evaluate((box: HTMLTextAreaElement) => box.selectionEnd), firstDraft.length);
});

test("A half-typed Doc question is still there after the tab is closed", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  const chat = `${origin}/doc-chats?mode=live&chat=${id}`;
  await page.goto(chat);
  await page.getByLabel("Question for Doc").fill(firstDraft);
  const next = await page.context().newPage();
  t.after(() => next.close());
  await next.goto(chat);
  const composer = next.getByLabel("Question for Doc");
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue(firstDraft);
});

test("Sending a Doc question clears the saved draft", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  const chat = `${origin}/doc-chats?mode=live&chat=${id}`;
  const composer = page.getByLabel("Question for Doc");
  await page.goto(chat);
  await composer.fill(firstDraft);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(composer).toHaveValue("");
  const next = await page.context().newPage();
  t.after(() => next.close());
  await next.goto(chat);
  const restored = next.getByLabel("Question for Doc");
  await expect(restored).toBeEnabled();
  await expect(restored).toHaveValue("");
});

test("Two Doc conversations keep separate drafts", async (t) => {
  const { page, origin } = await questionDraftFixture(t, [conversation, otherConversation]);
  const firstChat = `${origin}/doc-chats?mode=live&chat=${id}`;
  const otherChat = `${origin}/doc-chats?mode=live&chat=${otherId}`;
  const composer = page.getByLabel("Question for Doc");
  await page.goto(firstChat);
  await composer.fill(firstDraft);
  await page.goto(otherChat);
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue("");
  await composer.fill(otherDraft);
  const next = await page.context().newPage();
  t.after(() => next.close());
  await next.goto(firstChat);
  const restored = next.getByLabel("Question for Doc");
  await expect(restored).toBeEnabled();
  await expect(restored).toHaveValue(firstDraft);
  await next.goto(otherChat);
  await expect(restored).toBeEnabled();
  await expect(restored).toHaveValue(otherDraft);
});

test("New chat keeps a draft already typed on a new chat and drops it when leaving a conversation", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  const composer = page.getByLabel("Question for Doc");
  const newChat = page.getByRole("link", { name: "New chat" }).first();
  await page.goto(`${origin}/doc-chats?mode=live`);
  await expect(composer).toBeEnabled();
  await composer.fill(firstDraft);
  await newChat.click();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue(firstDraft);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(composer).toBeEnabled();
  await newChat.click();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue("");
});

test("Emptying the Doc question box clears its saved draft", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  const chat = `${origin}/doc-chats?mode=live&chat=${id}`;
  const composer = page.getByLabel("Question for Doc");
  await page.goto(chat);
  await composer.fill(firstDraft);
  await composer.fill("");
  await page.reload();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue("");
});

test("Blocked device storage still lets the partner type and send a Doc question", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  await page.addInitScript(() => {
    const fail = () => {
      throw new DOMException("Storage blocked", "SecurityError");
    };
    for (const target of [window.localStorage, window.sessionStorage]) {
      target.setItem = fail;
      target.getItem = fail;
      target.removeItem = fail;
    }
  });
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  const composer = page.getByLabel("Question for Doc");
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(composer).toBeEnabled();
  await composer.fill(firstDraft);
  await expect(composer).toHaveValue(firstDraft);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  assert.deepEqual(errors, []);
});

test("Doc accepts engine IDs without RFC version or variant bits", async (t) => {
  const engineId = "11111111-2222-3333-4444-555555555555";
  const engineConversation = { ...conversation, id: engineId };
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [engineConversation], next_before: engineId });
    if (path === `/api/engine/doc/conversations/${engineId}`)
      return Response.json({ conversation: engineConversation, turns: [] });
    if (path === "/api/engine/doc/turns") {
      const ask = await request.json();
      assert.equal(ask.conversation_id, engineId);
      return Response.json({
        conversation_id: engineId,
        turn: { ...answeredTurn, id: engineId, idempotency_key: engineId },
      });
    }
    return Response.json({}, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?mode=live`);
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await page.getByRole("link", { name: question }).click();
  await page.getByLabel("Question for Doc").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
});

test("Single answers and waiting questions omit model credit", async (t) => {
  let source: string | null = "backup";
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === `/api/engine/doc/conversations/${id}`)
      return Response.json({
        conversation,
        turns: [
          {
            ...answeredTurn,
            idempotency_key: id,
            answered_by: source,
            state: source ? "answered" : "queued",
            answer: source ? answeredTurn.answer : null,
            waiting_reason: source ? null : "Doc answers when your Mac is on.",
          },
        ],
      });
    return Response.json({}, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(page.getByText("Answered by backup")).toHaveCount(0);
  source = "mac";
  await page.reload();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(page.getByText("Answered by backup")).toHaveCount(0);
  source = "future-source";
  await page.reload();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(page.getByText("Answered by backup")).toHaveCount(0);
  source = null;
  await page.reload();
  await expect(page.getByText("Doc answers when your Mac is on.")).toBeVisible();
  await expect(page.getByText("Answered by backup")).toHaveCount(0);
});

test("A reopened Doc question keeps its place and lets the partner draft a follow-up as it refreshes", async (t) => {
  const waitingLines = [
    "Doc answers when your Mac is on.",
    "Doc is paused until your model's plan resets.",
    "On the Mac that runs Doc, sign in again to the AI app Doc was set up with.",
    "Doc is waiting for a free slot on your Mac.",
    "Doc is waiting for a new reason.",
  ] as const;
  const saved = { ...answeredTurn, idempotency_key: id };
  let state = "queued";
  let waitingReason: string | null = waitingLines[0];
  const detailPath = `/api/engine/doc/conversations/${id}`;
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === detailPath)
      return Response.json({
        conversation,
        turns: [{ ...saved, state, waiting_reason: waitingReason, answer: state === "answered" ? saved.answer : null }],
      });
    return Response.json({}, { status: 404 });
  });
  const docReads: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/engine/doc/")) docReads.push(path);
  });
  await pausedClock(page, new Date(created_at));
  const url = `${origin}/doc-chats?mode=live&chat=${id}`;
  const live = await docSocket(page);
  await page.goto(url);
  await expect(page.getByText(waitingLines[0], { exact: true })).toBeVisible();
  const composer = page.getByLabel("Question for Doc");
  const send = page.getByRole("button", { name: "Send", exact: true });
  await page.locator('input[type="file"]').setInputFiles(questionPdf);
  const attachment = page.getByRole("button", { name: `Remove ${questionPdf.name}` });
  await expect(attachment).toBeVisible();
  await composer.fill("Any follow-ups?");
  await expect(send).toBeEnabled();

  for (const waiting_reason of waitingLines.slice(1)) {
    waitingReason =
      waiting_reason === "On the Mac that runs Doc, sign in again to the AI app Doc was set up with."
        ? "Sign in to Claude Code on your Mac."
        : waiting_reason === "Doc is paused until your model's plan resets."
          ? "Doc is paused until your Claude plan resets."
          : waiting_reason;
    await live.notice();
    await expect(page.getByText(waiting_reason, { exact: true })).toBeVisible();
  }
  state = "working";
  waitingReason = null;
  await live.notice();
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();

  state = "answered";
  await live.notice();
  await expect(page.getByText(saved.answer.text)).toBeVisible();
  await expect(page.getByText(question, { exact: true }).and(page.locator("p"))).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Check for answer|Refresh chat/ })).toHaveCount(0);
  await expect(page).toHaveURL(url);
  await expect(composer).toHaveValue("Any follow-ups?");
  await expect(composer).toBeFocused();
  await expect(attachment).toBeVisible();
  await expect(send).toBeEnabled();

  await page.clock.runFor(15_000);
  const linkPath = "/api/engine/doc/link";
  const sharesPath = "/api/engine/doc/shares";
  assert.equal(docReads.filter((path) => path === "/api/engine/doc/conversations").length, 1);
  assert.equal(
    docReads.filter((path) => path === sharesPath).length,
    1,
    "turn refresh does not reload incoming shares",
  );
  assert.equal(
    docReads.filter((path) => path === linkPath).length,
    waitingLines.length + 2,
    "the Mac status is read once on load and again each time the question's state changes",
  );
});

const optedInDetailPath = `${detailPath}?knowledge_draft=1&debrief=1`;
const queuedTurn = { ...answeredTurn, idempotency_key: id, state: "queued", answer: null };
const answered = { ...answeredTurn, idempotency_key: id };

function waitingChat(t: TestContext) {
  return docChatFixture(t, (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({ conversation, turns: [queuedTurn] });
      default:
        return Response.json({}, { status: 404 });
    }
  });
}

async function openWaitingChat(page: Awaited<ReturnType<typeof waitingChat>>["page"], origin: string) {
  const initialShares = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/engine/doc/shares",
  );
  const initialLink = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/engine/doc/link");
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  await Promise.all([initialShares, initialLink]);
}

test("Back reloads Ask Doc once and a failed session check cannot read the saved chat", async (t) => {
  const { page, origin } = await waitingChat(t);
  await pausedClock(page, new Date(created_at));
  const url = `${origin}/doc-chats?mode=live&chat=${id}`;
  await page.goto(url);
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  const composer = page.getByLabel("Question for Doc");
  await composer.fill("An unsent Back follow-up");

  let reloads = 0;
  let detailReads = 0;
  await page.route(url, (route) => {
    reloads++;
    return route.continue();
  });
  await page.route(
    (url) => url.pathname === detailPath,
    (route) => {
      detailReads++;
      return route.fulfill({ json: { conversation, turns: [answered] } });
    },
  );
  const sessionUrl = "**/auth/session";
  await page.route(sessionUrl, (route) => route.fulfill({ status: 503 }));
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow")));
  assert.equal(reloads, 0);

  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(page.getByRole("button", { name: "Retry loading" })).toBeVisible({ timeout: 5_000 });
  await page.clock.runFor(5_000);
  assert.equal(reloads, 1);
  assert.equal(detailReads, 0);
  await expect(page.getByText(/^Doc is working · /)).toHaveCount(0);

  await page.unroute(sessionUrl);
  await page.getByRole("button", { name: "Retry loading" }).click();
  await expect(page.getByText(answered.answer.text)).toBeVisible();
  await expect(composer).toHaveValue("An unsent Back follow-up");
  assert.equal(detailReads, 1);
  assert.equal(reloads, 1);
});

test("Ask Doc waits for notices and catches up after a socket disconnect", async (t) => {
  let waitingReason: string | null = null;
  let finished = false;
  let reads = 0;
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === detailPath) {
      reads++;
      return Response.json({
        conversation,
        turns: [finished ? answered : { ...queuedTurn, waiting_reason: waitingReason }],
      });
    }
    return Response.json({}, { status: 404 });
  });
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page, { autoHello: false });
  await openWaitingChat(page, origin);

  await live.hello();
  await live.disconnect();
  waitingReason = "Doc answers when your Mac is on.";
  await live.resume("replay");
  await expect(page.getByText("Doc answers when your Mac is on.", { exact: true })).toBeVisible();

  const before = reads;
  await live.notice(id, "deal");
  await page.clock.fastForward(130_000);
  assert.equal(reads, before, "clock ticks and other topics do not read the turn");

  await live.disconnect();
  finished = true;
  await live.resume("reset");
  await expect(page.getByText(answered.answer.text)).toBeVisible();
  assert.equal(reads, before + 1, "reset reads the visible turn once");
});

for (const [failure, wake] of [
  ["503", "backoff"],
  ["503", "focus"],
  ["503", "visibility"],
  ["invalid JSON", "backoff"],
  ["invalid schema", "backoff"],
] as const) {
  test(`Ask Doc recovers from a final live read with ${failure} on ${wake}`, async (t) => {
    let finished = false;
    let finalReads = 0;
    const { page, origin } = await docChatFixture(t, (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations")
        return Response.json({ conversations: [conversation], next_before: null });
      if (path !== detailPath) return Response.json({}, { status: 404 });
      if (finished && ++finalReads === 1) {
        if (failure === "503") return Response.json({}, { status: 503 });
        if (failure === "invalid JSON") return new Response("{", { headers: { "content-type": "application/json" } });
        return Response.json({ conversation });
      }
      return Response.json({ conversation, turns: [finished ? answered : queuedTurn] });
    });
    await page.addInitScript(() => {
      Math.random = () => 0.5;
    });
    await pausedClock(page, new Date(created_at));
    const live = await docSocket(page, { autoHello: false });
    await openWaitingChat(page, origin);
    await live.hello();

    const composer = page.getByLabel("Question for Doc");
    await page.locator('input[type="file"]').setInputFiles(questionPdf);
    await composer.fill("Keep this follow-up");
    const failedRead = page.waitForResponse(
      (response) => response.url().endsWith(optedInDetailPath) && response.status() === (failure === "503" ? 503 : 200),
    );
    finished = true;
    await live.notice();
    await failedRead;
    await expect(page.getByText(/^Doc is working · /)).toBeVisible();

    if (wake === "backoff") {
      await expect
        .poll(async () => {
          await page.clock.runFor(1_000);
          return finalReads;
        })
        .toBe(2);
    } else if (wake === "focus") {
      await expect
        .poll(async () => {
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          return finalReads;
        })
        .toBe(2);
    } else {
      const visibility = (hidden: boolean) => {
        Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
        document.dispatchEvent(new Event("visibilitychange"));
      };
      await page.evaluate(visibility, true);
      await page.clock.runFor(5_000);
      assert.equal(finalReads, 1, "the hidden page has no retry timer");
      await page.evaluate(visibility, false);
    }
    await expect(page.getByText(answered.answer.text)).toBeVisible();
    await expect(composer).toHaveValue("Keep this follow-up");
    await expect(composer).toBeFocused();
    await expect(page.getByRole("button", { name: `Remove ${questionPdf.name}` })).toBeVisible();
    await page.clock.runFor(5_000);
    assert.equal(finalReads, 2, "a successful read clears its retry");
  });
}

test("Ask Doc respects Retry-After on focus and stops after three automatic retries", async (t) => {
  let throttled = false;
  let failedReads = 0;
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path !== detailPath) return Response.json({}, { status: 404 });
    if (!throttled) return Response.json({ conversation, turns: [queuedTurn] });
    failedReads++;
    return Response.json({}, { status: 429, headers: { "retry-after": "3" } });
  });
  await page.addInitScript(() => {
    Math.random = () => 0.5;
  });
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page, { autoHello: false });
  await openWaitingChat(page, origin);
  await live.hello();

  throttled = true;
  const firstFailure = page.waitForResponse(
    (response) => response.url().endsWith(optedInDetailPath) && response.status() === 429,
  );
  await live.notice();
  await firstFailure;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.runFor(2_999);
  assert.equal(failedReads, 1);
  for (const count of [2, 3, 4]) {
    await expect
      .poll(async () => {
        await page.clock.runFor(1_000);
        return failedReads;
      })
      .toBe(count);
  }
  await page.clock.runFor(30_000);
  assert.equal(failedReads, 4);
  throttled = false;
  const resumed = page.waitForResponse(`${origin}${optedInDetailPath}`);
  await live.notice();
  assert.equal((await resumed).status(), 200);
});

test("An unavailable chat keeps the unsent question and other recent chats for the same account", async (t) => {
  const other = { ...conversation, id: answeredTurn.id, title: "Another example chat" };
  let unavailable = false;
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation, other], next_before: null });
    if (path === detailPath && !unavailable) return Response.json({ conversation, turns: [queuedTurn] });
    return Response.json({}, { status: 404 });
  });
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  const composer = page.getByLabel("Question for Doc");
  const otherChat = page.getByRole("link", { name: other.title });
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await expect(otherChat).toBeVisible();
  await composer.fill("An unsent follow-up");

  unavailable = true;
  await live.notice();
  await expect(page.locator("#main").getByRole("status")).toHaveText("Conversation unavailable");
  await expect(composer).toHaveValue("An unsent follow-up");
  await expect(composer).toBeEnabled();
  await expect(otherChat).toBeVisible();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
});

test("Ask Doc retries an exhausted read when the budget refills", async (t) => {
  const { page, origin } = await waitingChat(t);
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await openWaitingChat(page, origin);

  const reads = await page.evaluateHandle(
    async ({ detailPath, conversation, answered }) => {
      const { privateSession } = await import(String("/js/ui-private-session.generated.js"));
      const session = privateSession();
      const paths: string[] = [];
      window.fetch = async (input) => {
        const path = String(input);
        if (path === "/fixture/other-read") return Response.json({});
        paths.push(path);
        if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "joe-test" });
        if (path === detailPath) return Response.json({ conversation, turns: [answered] });
        return Response.json({}, { status: 404 });
      };
      await Promise.allSettled(Array.from({ length: 600 }, () => session.fetch("/fixture/other-read")));
      return paths;
    },
    { detailPath: optedInDetailPath, conversation, answered },
  );
  const paused = page.getByRole("status", { includeHidden: true }).filter({ hasText: /paused/i });
  await live.notice();
  await expect(paused).toHaveCount(1);
  assert.deepEqual(await reads.jsonValue(), [], "the first chat read is refused");
  await page.keyboard.press("Shift");
  const noticesAfterInput = await paused.count();
  await expect
    .poll(async () => {
      await page.clock.fastForward(5_000);
      return (await reads.jsonValue()).includes(optedInDetailPath);
    })
    .toBe(true);
  await expect(page.getByText(answered.answer.text)).toBeVisible();
  assert.deepEqual(
    (await reads.jsonValue()).filter((path) => path !== "/api/engine/doc/link"),
    [optedInDetailPath],
    "the retained notice reads after the budget refills",
  );
  assert.equal(noticesAfterInput, 1, "input does not clear the pause");
  await expect(paused).toHaveCount(0);
  await reads.dispose();
});

test("Doc links to app records and renders other source labels as text", async (t) => {
  const ref = { kind: "deal", id };
  const href = `/deals?deal=${id}`;
  const unsafe = [
    { ref, label: "Script source", href: "javascript:void(0)" },
    { ref, label: "External source", href: "https://example.test/deal" },
    { ref, label: "Network-path source", href: "//example.test/deal" },
    { ref, label: "Backslash source", href: "/\\example.test/deal" },
    { ref, label: "Data source", href: "data:text/plain,example" },
  ];
  const turn = {
    ...answeredTurn,
    idempotency_key: id,
    answer: {
      ...answeredTurn.answer,
      sources: [{ ref, label: "Example deal record", href }, ...unsafe],
    },
  };
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === `/api/engine/doc/conversations/${id}`) return Response.json({ conversation, turns: [turn] });
    return Response.json({}, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByRole("link", { name: "Example deal record" })).toHaveAttribute("href", href);
  for (const { label } of unsafe) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: label })).toHaveCount(0);
  }
});

test("Session invalidation aborts an in-flight Doc refresh and clears the chat", async (t) => {
  const waiting = "Doc answers when your Mac is on.";
  const turn = { ...answeredTurn, idempotency_key: id, state: "queued", answer: null, waiting_reason: waiting };
  const detailPath = `/api/engine/doc/conversations/${id}`;
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === detailPath) return Response.json({ conversation, turns: [turn] });
    return Response.json({}, { status: 404 });
  });
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(waiting, { exact: true })).toBeVisible();
  const composer = page.getByLabel("Question for Doc");
  await composer.fill("Any follow-ups?");

  let requests = 0;
  await page.route(`${origin}${optedInDetailPath}`, () => {
    requests++;
  });
  const started = page.waitForRequest(`${origin}${optedInDetailPath}`);
  await live.notice();
  const request = await started;
  const aborted = page.waitForEvent("requestfailed", (failed) => failed === request);
  await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
  await aborted;
  await expect(page.locator("#main").getByRole("status")).toHaveText("Sign in again to open your chats.");
  await expect(page.getByText(question, { exact: true })).toHaveCount(0);
  await expect(composer).toHaveValue("");
  await page.clock.runFor(15_000);
  assert.equal(requests, 1);
});

test("Unmounting Ask Doc cancels its live read and leaves the tab socket running", async (t) => {
  const { page, origin } = await waitingChat(t);
  const url = `${origin}/doc-chats?mode=live&chat=${id}`;
  await page.route(url, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace('<main id="main"', '<main id="fixture-doc-host"');
    await route.fulfill({ response, body });
  });
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(url);
  const dispose = await page.evaluateHandle(async () => {
    const { mountDocChat } = await import(String("/js/ui-doc-chat.generated.js"));
    const host = document.getElementById("fixture-doc-host");
    if (!host) throw Error("Missing Doc fixture host");
    host.id = "main";
    return mountDocChat(host);
  });
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();

  const requests = await page.evaluateHandle((path) => {
    const observed = { reads: 0, aborted: false };
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      if (input !== path) return fetch(input, init);
      observed.reads++;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          observed.aborted = true;
          reject(init.signal?.reason);
        });
      });
    };
    return observed;
  }, optedInDetailPath);
  await live.notice();
  await expect.poll(() => requests.evaluate(({ reads }) => reads)).toBe(1);
  await dispose.evaluate((unmount) => unmount());
  await expect(page.getByLabel("Question for Doc")).toHaveCount(0);
  await expect.poll(() => requests.evaluate(({ aborted }) => aborted)).toBe(true);
  await live.notice();
  await page.clock.runFor(1000);
  assert.deepEqual(await requests.jsonValue(), { reads: 1, aborted: true });
  await requests.dispose();
  await dispose.dispose();
});

test("Recent chats pages on a phone and opens the chosen conversation", async (t) => {
  const older = { ...conversation, id: "00000000-0000-4000-8000-000000000003", title: "An older question" };
  let failOlder = true;
  const { page, origin } = await docChatFixture(t, (request) => {
    const url = new URL(request.url);
    if (url.searchParams.has("before") && failOlder) return Response.json({}, { status: 503 });
    if (url.pathname === "/api/engine/doc/conversations")
      return Response.json(
        url.searchParams.has("before")
          ? { conversations: [older], next_before: null }
          : { conversations: [conversation], next_before: id },
      );
    return Response.json({ conversation: older, turns: [] });
  });
  await page.goto(`${origin}/doc-chats?mode=live`);
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await page.getByRole("button", { name: "Older chats" }).click();
  await expect(page.locator("#main").getByRole("status")).toHaveText("Chats couldn’t be loaded.");
  failOlder = false;
  await page.getByRole("button", { name: "Older chats" }).click();
  await expect(page.getByRole("link", { name: older.title })).toBeVisible();
  await page.getByRole("link", { name: older.title }).click();
  await expect(page.getByLabel("Question for Doc")).toBeVisible();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test("Ask Doc opens inside the app shell with full-size targets on a phone", async (t) => {
  const deal = {
    ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000004" },
    label: "Example Clinic Lease",
    href: "/deals/00000000-0000-4000-8000-000000000004",
  };
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: id })
      : Response.json({
          conversation,
          turns: [{ ...answeredTurn, idempotency_key: id, answer: { ...answeredTurn.answer, sources: [deal] } }],
        }),
  );
  await page.setViewportSize({ width: 1440, height: 844 });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Ask Doc / ${question}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("link", { name: deal.label })).toBeVisible();
  const toolbar = page.getByRole("region", { name: "App controls" });
  const title = toolbar.getByRole("heading", { level: 1 });
  await expect(title).toHaveText(question, { useInnerText: true });
  const titleSize = await title
    .locator(".doc-chat__title")
    .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
  const actionSize = await page
    .locator("#docBand .doc-chat__band-action")
    .first()
    .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
  assert.ok(actionSize < titleSize, "the phone toolbar label is smaller than the chat title");
  const [recentChats, heading, newChat] = await Promise.all(
    [toolbar.getByRole("button", { name: "Recent chats" }), title, toolbar.getByRole("link", { name: "New chat" })].map(
      (control) => control.boundingBox(),
    ),
  );
  assert.ok(
    recentChats && heading && newChat && recentChats.x < heading.x && heading.x < newChat.x,
    "the top bar reads Recent chats, the chat's title, then New chat, matching Tab order",
  );
  // New chat is the page's one add, so the shell keeps only the top bar's last 92px, for its search and account.
  assert.ok(
    newChat && newChat.x + newChat.width <= 390 - 92 + 1,
    `New chat ends before the shell's controls, at ${newChat && newChat.x + newChat.width}`,
  );
  // Recent chats, the title that renames the chat, and New chat.
  await expect(toolbar.locator("a:visible, button:visible")).toHaveCount(3);
  assert.equal(
    await title.evaluate((element) => element.scrollWidth <= element.clientWidth),
    true,
    "a title that fits is not cut short",
  );
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  const targets = page.locator("#main").locator("a:visible, button:visible");
  assert.ok((await targets.count()) >= 5);
  for (const target of await targets.all()) {
    const box = await target.boundingBox();
    assert.ok(box && box.height >= 44, `${await target.textContent()} is ${box?.height}px tall`);
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

for (const [width, height] of [
  [1280, 640],
  [1440, 900],
] as const) {
  test(`A long Ask Doc chat fits one screen at its latest turn at ${width}x${height}`, async (t) => {
    const chatTitle = (index: number) => `Example question ${index + 1} about the sample clinic lease`;
    const chats = Array.from({ length: 16 }, (_, index) => ({
      ...conversation,
      id: `00000000-0000-4000-8000-${String(100 + index).padStart(12, "0")}`,
      title: chatTitle(index),
    }));
    const turns = Array.from({ length: 10 }, (_, index) => ({
      ...answeredTurn,
      id: `00000000-0000-4000-8000-${String(200 + index).padStart(12, "0")}`,
      position: index + 1,
      idempotency_key: id,
      question: `Example question ${index + 1}?`,
      answer: { ...answeredTurn.answer, text: `Example answer ${index + 1}.\nIt has a second line.\nAnd a third.` },
    }));
    const { page, origin } = await docChatFixture(t, async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations")
        return Response.json({ conversations: [conversation, ...chats], next_before: null });
      if (path !== "/api/engine/doc/turns") return Response.json({ conversation, turns });
      const { question, idempotency_key } = await request.json();
      return Response.json({
        conversation_id: id,
        turn: {
          ...answeredTurn,
          id: `00000000-0000-4000-8000-${"3".repeat(12)}`,
          position: 11,
          question,
          idempotency_key,
        },
      });
    });
    await page.setViewportSize({ width, height });
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const latest = page.getByText("Example answer 10.", { exact: false });
    await expect(latest).toBeVisible();
    assert.equal(
      await page.evaluate(() =>
        [document.scrollingElement, document.getElementById("appMainSlot")].every(
          (node) => node && node.scrollHeight <= node.clientHeight,
        ),
      ),
      true,
      "the page itself does not scroll",
    );
    const inView = async (locator: Locator) => {
      const box = await locator.boundingBox();
      return Boolean(box && box.y >= 0 && box.y + box.height <= height);
    };
    assert.equal(await inView(latest), true, "the chat opens at its latest answer");
    assert.equal(await inView(page.getByRole("button", { name: "Send", exact: true })), true, "Send stays on screen");
    assert.equal(await inView(page.getByRole("link", { name: "New chat" })), true);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Ask Doc / ${question}`);
    // The sidebar names Ask Doc; the page itself does not repeat it as a link.
    await expect(page.locator("#appLayout").getByRole("link", { name: "Ask Doc", exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeInViewport();
    await expect(page.getByRole("heading", { name: "Recent chats" })).toHaveCount(0);
    const chat = page.getByRole("link", { name: chatTitle(15) });
    await chat.scrollIntoViewIfNeeded();
    assert.equal(await inView(chat), true, "Recent chats scrolls inside itself");
    assert.equal(await page.evaluate(() => document.getElementById("appMainSlot")?.scrollTop), 0);
    const pane = page.locator(".doc-chat__scroll");
    const inPane = async (locator: Locator) => {
      const [box, frame] = await Promise.all([locator.boundingBox(), pane.boundingBox()]);
      return Boolean(box && frame && box.y >= frame.y && box.y + box.height <= frame.y + frame.height);
    };
    assert.equal(await inPane(latest), true);
    await pane.evaluate((node) => node.scrollTo({ top: -node.scrollHeight }));
    assert.equal(await inPane(latest), false, "the partner scrolled up the conversation");
    await page.getByLabel("Question for Doc").fill("Example follow-up question?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const sent = page.locator(".doc-chat__turns").getByText("Example follow-up question?", { exact: true });
    await expect(sent).toBeVisible();
    assert.equal(await inPane(sent), true, "a sent question shows at the bottom of the conversation");
  });
}

for (const { touch, fits } of [
  { touch: false, fits: { icon: (h: number) => h >= 28 && h <= 32, row: (h: number) => h >= 28 } },
  { touch: true, fits: { icon: (h: number) => h >= 44, row: (h: number) => h >= 44 } },
]) {
  test(`On a computer with ${touch ? "touch" : "a mouse"} the chats list takes its sizes from the pointer`, async (t) => {
    const { page, origin } = await docChatFixture(
      t,
      () => Response.json({ conversations: [conversation], next_before: null }),
      undefined,
      { viewport: { width: 1280, height: 640 }, hasTouch: touch },
    );
    await page.goto(`${origin}/doc-chats?mode=live`);
    const list = page.getByRole("complementary", { name: "Chats" });
    const height = async (locator: Locator) => Math.round((await locator.boundingBox())?.height ?? 0);
    const icon = await height(list.getByRole("link", { name: "New chat" }));
    const row = await height(list.getByRole("link", { name: question }));
    assert.ok(fits.icon(icon), `New chat is ${icon}px`);
    assert.ok(fits.row(row), `a chat row is ${row}px`);
  });
}

test("On a computer the chats list stays open, newest first, with each chat's Central time, day or date", async (t) => {
  const chats = (
    [
      ["Morning question", "2026-11-25T15:12:00Z", "9:12 AM"],
      ["Night question", "2026-11-25T05:30:00Z", "Tue"],
      ["Six days ago", "2026-11-19T18:00:00Z", "Thu"],
      ["A week ago", "2026-11-18T18:00:00Z", "Nov 18"],
      ["Last year", "2025-12-30T18:00:00Z", "Dec 30, 2025"],
    ] as const
  ).map(([title, at, shown], index) => ({
    chat: { id: `00000000-0000-4000-8000-${String(400 + index).padStart(12, "0")}`, title, created_at: at },
    shown,
  }));
  const { page, origin } = await docChatFixture(
    t,
    () => Response.json({ conversations: chats.map(({ chat }) => chat), next_before: null }),
    undefined,
    { viewport: { width: 1440, height: 900 }, hasTouch: false },
  );
  await pausedClock(page, new Date("2026-11-25T18:00:00Z"));
  await page.goto(`${origin}/doc-chats?mode=live`);
  const list = page.getByRole("complementary", { name: "Chats" });
  await expect(list.getByRole("link", { name: /^Morning question/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Recent chats", exact: true })).toBeHidden();
  await expect(list.locator(".doc-chat__chat-name")).toHaveText(chats.map(({ chat }) => chat.title));
  await expect(list.locator("time")).toHaveText(
    chats.map(({ shown }) => shown),
    { useInnerText: true },
  );
  await expect(list.getByText("Chats", { exact: true })).toHaveCount(0);
  for (const row of await list.getByRole("link").all()) {
    const box = await row.boundingBox();
    assert.ok(box && box.height <= 40, `${await row.textContent()} is one ${box?.height}px row`);
  }
  await expect(page.getByText("What do you need?")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Ask Doc");
});

test("The conversation is one column: the question boxed on the right, Doc's answer plain with record chips, and the line where the answer lands", async (t) => {
  const asked = "2026-11-25T17:59:48Z";
  const turn = (n: number, fields: object) => ({
    ...answeredTurn,
    id: `00000000-0000-4000-8000-${String(500 + n).padStart(12, "0")}`,
    position: n,
    idempotency_key: `00000000-0000-4000-8000-${String(600 + n).padStart(12, "0")}`,
    created_at: asked,
    ...fields,
  });
  const sources = [
    { ref: { kind: "deal", id }, label: "Example Dental", href: `/deals?deal=${id}` },
    { ref: { kind: "client", id }, label: "Example Client", href: `/relationships?party=${id}` },
    { ref: { kind: "email", id }, label: "Lease draft timing", href: "/inbox" },
  ];
  const turns = [
    turn(1, {
      question: `${question} And which of them still need a signed lease, an updated rent roll or a tenant estoppel before they can close?`,
      answer: { ...answeredTurn.answer, sources },
      answered_by: "backup",
    }),
    turn(2, { state: "failed", answer: null }),
    turn(3, { state: "queued", answer: null, waiting_reason: "Doc answers when your Mac is on." }),
    turn(4, { state: "working", answer: null }),
  ];
  const { page, origin } = await docChatFixture(
    t,
    (request) =>
      new URL(request.url).pathname === "/api/engine/doc/conversations"
        ? Response.json({ conversations: [conversation], next_before: null })
        : Response.json({ conversation, turns }),
    undefined,
    { viewport: { width: 1440, height: 900 }, hasTouch: false },
  );
  await pausedClock(page, new Date("2026-11-25T18:00:00Z"));
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const working = page.getByText(/^Doc is working · /);
  await expect(working).toHaveText("Doc is working · 12s");
  await expect(working).toHaveAttribute("aria-live", "off");
  await page.clock.runFor(3000);
  await expect(working).toHaveText("Doc is working · 15s");
  await expect(page.getByText("Doc couldn’t answer.")).toBeVisible();
  await expect(page.getByText("Doc answers when your Mac is on.")).toBeVisible();
  await expect(page.getByText("Answered by backup")).toHaveCount(0);

  const chips = page.getByRole("list", { name: "Sources" }).getByRole("link");
  await expect(chips).toHaveText(sources.map(({ label }) => label));
  for (const chip of await chips.all()) await expect(chip.locator("svg")).toHaveCount(1);

  const box = async (locator: Locator) => {
    const rect = await locator.boundingBox();
    assert.ok(rect);
    return rect;
  };
  const turnList = page.getByRole("region", { name: "Conversation" }).getByRole("list").first();
  const column = await box(turnList);
  const asking = await box(page.locator(".doc-chat__question").first());
  const answer = page.getByText(answeredTurn.answer.text, { exact: true });
  assert.equal(column.width, 720, "the conversation is a 720px column");
  assert.ok(Math.abs(asking.x + asking.width - (column.x + column.width)) <= 1, "the question sits on the right");
  assert.ok(asking.width > column.width * 0.7, "the question is long enough to need the cap");
  assert.ok(asking.width <= column.width * 0.8, "the question box is at most 80% of the column");
  assert.ok(Math.abs((await box(answer)).x - column.x) <= 1, "the answer starts at the column's left edge");
  await expect(answer).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(answer).toHaveCSS("padding-left", "0px");
});

test("Failed turns show their reason or a fallback", async (t) => {
  let reason: string | null | undefined = "Doc lost this turn; ask again";
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({
          conversation,
          turns: [{ ...answeredTurn, idempotency_key: id, state: "failed", answer: null, failure_reason: reason }],
        }),
  );
  for (const [value, expected] of [
    [reason, "Doc lost this turn; ask again"],
    [null, "Doc couldn’t answer."],
    ["   ", "Doc couldn’t answer."],
    [undefined, "Doc couldn’t answer."],
  ] as const) {
    reason = value;
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    await expect(page.getByText(expected)).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  }
});

test("The default deal comparison has one readable column per deal and exact chips", async (t) => {
  const west = "00000000-0000-4000-8000-000000000004";
  const sources = [
    { ref: { kind: "deal", id }, label: "Example East Dental", href: `/deals?deal=${id}` },
    { ref: { kind: "deal", id: west }, label: "Example West Dental", href: `/deals?deal=${west}` },
  ];
  const text = [
    "Here are the two open deals.",
    "",
    "| Example East Dental | Example West Dental |",
    "| --- | --- |",
    "| Site Selection | Legal |",
    "| Tour the remaining suites | Review the latest lease draft |",
  ].join("\n");
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({
          conversation,
          turns: [{ ...answeredTurn, idempotency_key: west, answer: { ...answeredTurn.answer, text, sources } }],
        }),
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const table = page.getByRole("table");
    await expect(table.getByRole("columnheader")).toHaveText(sources.map(({ label }) => label));
    await expect(table.getByRole("cell")).toHaveText([
      "Site Selection",
      "Legal",
      "Tour the remaining suites",
      "Review the latest lease draft",
    ]);
    assert.ok(
      await table.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && element.scrollWidth <= element.clientWidth;
      }),
    );
    await expect(page.getByText("Here are the two open deals.")).toBeVisible();
    for (const { label, href } of sources)
      await expect(page.getByRole("link", { name: label, exact: true })).toHaveAttribute("href", href);
  }
});

const comparisonDeals = [
  { ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000041" }, label: "Example Dental", city: "East" },
  { ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000042" }, label: "Example Dental", city: "West" },
  { ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000043" }, label: "Example Clinic", city: "North" },
] as const;
const [eastDeal, westDeal, northDeal] = comparisonDeals;
const citylessDeals = [
  { ...eastDeal, city: null, phase: "Site Selection", owner: "Joe" },
  { ...westDeal, city: null, phase: "Legal", owner: "Dell" },
  { ...northDeal, city: null, phase: "", owner: null },
  { ...northDeal, ref: { ...northDeal.ref, id: "00000000-0000-4000-8000-000000000044" }, city: null },
];
const eastMatch = /Example Dental.*Deal.*East/;
const westMatch = /Example Dental.*Deal.*West/;
const northMatch = /Example Clinic.*Deal.*North/;
const leadMatch = /Example Dental.*Lead.*South/;
const comparisonQuestion = "Compare the phases of these deals.";
const tableQuestion = "Use a side-by-side table this time.";
const sectionsQuestion = "Use one section per deal this time.";
const comparisonTable = "| Example Dental | Example Dental |\n| --- | --- |\n| Site Selection | Legal |";
const comparisonSections = "Example Dental (East)\nSite Selection\n\nExample Dental (West)\nLegal";

async function comparisonFixture(
  t: TestContext,
  { width = 390, height = 844, theme = "light", savedTable = true, unavailable = false, cityless = false } = {},
) {
  const actor = theme === "light" ? "joe" : "dell";
  const asks: unknown[] = [];
  const preferenceWrites: string[] = [];
  const sources = [eastDeal, unavailable ? northDeal : westDeal].map((record) => ({
    ...record,
    href: `/deals?deal=${record.ref.id}`,
  }));
  const legacyText = "The earlier single-record answer.";
  const legacy = {
    ...answeredTurn,
    idempotency_key: answeredTurn.id,
    context: eastDeal.ref,
    answer: { ...answeredTurn.answer, text: legacyText, sources: sources.slice(0, 1) },
  };
  const turns = [legacy];
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      switch (path) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({ conversation, turns });
        case "/api/engine/doc/records":
          return Response.json({
            records: [
              ...(cityless ? citylessDeals : comparisonDeals),
              { ref: { ...eastDeal.ref, kind: "lead", id: savedId }, label: "Example Dental", city: "South" },
            ],
          });
        case "/api/engine/doc/turns": {
          const ask = await request.json();
          asks.push(ask);
          if (unavailable && asks.length === 1) return Response.json({ error: "not_found" }, { status: 404 });
          const table = ask.question === tableQuestion || (ask.question !== sectionsQuestion && savedTable);
          const turn = {
            ...legacy,
            id: ask.idempotency_key,
            idempotency_key: ask.idempotency_key,
            position: turns.length + 1,
            question: ask.question,
            context: ask.context,
            answer: { ...legacy.answer, text: table ? comparisonTable : comparisonSections, sources },
          };
          turns.push(turn);
          return Response.json({ conversation_id: id, turn });
        }
        default:
          if (request.method !== "GET" && path.startsWith("/api/engine/doc/preferences")) preferenceWrites.push(path);
          return Response.json({}, { status: 404 });
      }
    },
    () => actor,
    { viewport: { width, height }, hasTouch: width === 390 },
  );
  await page.addInitScript(
    ({ theme, actor }) => {
      localStorage.setItem(
        "doctorcre.visual-preferences",
        JSON.stringify({ theme, walkthroughSeen: { [actor]: true } }),
      );
    },
    { theme, actor },
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.getByText(legacyText)).toBeVisible();
  const box = page.getByRole("textbox", { name: "Question for Doc" });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const dialog = page.getByRole("dialog");
  async function pick(button: string, match: RegExp) {
    await page.getByRole("button", { name: button, exact: true }).click({ timeout: 2500 });
    await dialog.getByRole("searchbox").fill("Example");
    await dialog.getByRole("button", { name: match }).click();
  }
  async function pickPair() {
    await pick("Point Doc at a record", eastMatch);
    await pick("Add a second record", westMatch);
  }
  return { page, box, send, dialog, pick, pickPair, asks, preferenceWrites, sources, legacyText };
}

for (const width of [390, 1440]) {
  for (const theme of ["light", "dark"]) {
    test(`Doc's comparison picker distinguishes same-name deals without cities at ${width}px in ${theme}`, async (t) => {
      const { page, box, send, dialog, pick, asks } = await comparisonFixture(t, { width, theme, cityless: true });
      await page.getByRole("button", { name: "Point Doc at a record", exact: true }).click();
      await dialog.getByRole("searchbox").fill("Example");
      const first = dialog.getByRole("button", { name: "Example Dental Deal · Site Selection · Joe", exact: true });
      for (const name of [
        "Example Dental Deal · Legal · Dell",
        "Example Clinic Deal · Option 1",
        "Example Clinic Deal · Option 2",
      ]) {
        const choice = dialog.getByRole("button", { name, exact: true });
        await expect(choice).toBeVisible({ timeout: 2500 });
        assert.ok(await choice.evaluate((button) => button.scrollWidth <= button.clientWidth));
      }
      await expect(first).toBeVisible();
      assert.ok(await first.evaluate((button) => button.scrollWidth <= button.clientWidth));
      await first.click();
      await pick("Add a second record", /Example Dental Deal · Legal · Dell/);
      await box.fill(comparisonQuestion);
      await send.click();
      await expect(box).toHaveValue("");
      expect(asks).toEqual([
        {
          question: comparisonQuestion,
          idempotency_key: expect.any(String),
          conversation_id: id,
          context: { kind: "comparison", records: [eastDeal.ref, westDeal.ref] },
        },
      ]);
    });
  }
}

for (const [width, height] of [
  [390, 844],
  [1280, 640],
  [1440, 900],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Doc compares exact same-name picks in both layouts at ${width}px in ${theme}`, async (t) => {
      const savedTable = width === 1280 ? theme === "dark" : theme === "light";
      const { page, box, send, pickPair, asks, preferenceWrites, sources, legacyText } = await comparisonFixture(t, {
        width,
        height,
        theme,
        savedTable,
      });
      const questions = [
        [comparisonQuestion, savedTable],
        [savedTable ? sectionsQuestion : tableQuestion, !savedTable],
        ["How do these deals differ now?", savedTable],
      ] as const;
      async function checkTurn(question: string, tableExpected: boolean) {
        const turn = page
          .getByRole("listitem")
          .filter({ has: page.getByText(question, { exact: true }) })
          .first();
        const chips = turn.getByRole("list", { name: "Sources" }).getByRole("link");
        await expect(chips).toHaveCount(2);
        for (const [index, source] of sources.entries()) {
          const chip = chips.nth(index);
          await expect(chip).toHaveText(`${source.label} · ${source.city}`);
          await expect(chip).toHaveAttribute("href", source.href);
          assert.ok(await chip.evaluate((element) => element.getBoundingClientRect().right <= innerWidth));
        }
        const table = turn.getByRole("table");
        if (tableExpected) {
          await expect(table.getByRole("columnheader")).toHaveText(["Example Dental", "Example Dental"]);
          await expect(table.getByRole("cell")).toHaveText(["Site Selection", "Legal"]);
          assert.ok(
            await table.evaluate(
              (element) =>
                element.getBoundingClientRect().right <= innerWidth && element.scrollWidth <= element.clientWidth,
            ),
          );
        } else {
          await expect(table).toHaveCount(0);
          await expect(turn.locator(".doc-chat__reply")).toHaveText(comparisonSections.split(/\n+/));
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }

      for (const [question, table] of questions) {
        await pickPair();
        await box.fill(question);
        await send.click();
        await checkTurn(question, table);
      }
      expect(asks).toEqual(
        questions.map(([question]) => ({
          question,
          idempotency_key: expect.any(String),
          conversation_id: id,
          context: { kind: "comparison", records: [eastDeal.ref, westDeal.ref] },
        })),
      );
      assert.deepEqual(preferenceWrites, []);
      await page.reload();
      await expect(page.getByText(legacyText)).toBeVisible();
      const legacy = page.getByRole("list", { name: "Sources" }).first().getByRole("link");
      await expect(legacy).toHaveAttribute("href", `/deals?deal=${eastDeal.ref.id}`);
      for (const [question, table] of questions) await checkTurn(question, table);
    });
  }
}

for (const [scenario, match, message] of [
  ["duplicate ID", eastMatch, /already picked/i],
  ["mixed kinds", leadMatch, /same kind/i],
] as const) {
  test(`Doc refuses ${scenario} before sending a comparison`, async (t) => {
    const { box, dialog, pick, asks } = await comparisonFixture(t);
    await box.fill(comparisonQuestion);
    await pick("Point Doc at a record", eastMatch);
    await pick("Add a second record", match);
    await expect(dialog.getByRole("status")).toHaveText(message);
    await expect(dialog).toBeVisible();
    await expect(box).toHaveValue(comparisonQuestion);
    assert.deepEqual(asks, []);
  });
}

test("Doc asks for a replacement record and keeps the question and other pick", async (t) => {
  const { page, box, send, pick, pickPair, asks } = await comparisonFixture(t, { unavailable: true });
  await pickPair();
  await box.fill(comparisonQuestion);
  await send.click();
  const prompt = page
    .locator("#main")
    .getByRole("status")
    .filter({ hasText: /no longer available.*replacement/i });
  await expect(prompt).toBeVisible();
  await expect(box).toHaveValue(comparisonQuestion);
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "Remove Example Dental · West" }).click();
  await expect(page.getByRole("button", { name: "Remove Example Dental", exact: true })).toBeVisible();
  await expect(send).toBeDisabled();
  await pick("Add a second record", westMatch);
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "Remove Example Dental · West" }).click();
  await pick("Add a second record", northMatch);
  await expect(prompt).toHaveCount(0);
  await send.click();
  await expect(box).toHaveValue("");
  const chips = page.getByRole("list", { name: "Sources" }).last().getByRole("link");
  await expect(chips).toHaveCount(2);
  await expect(chips.nth(1)).toHaveAttribute("href", `/deals?deal=${northDeal.ref.id}`);
  expect(asks).toEqual(
    [westDeal.ref, northDeal.ref].map((second) => ({
      question: comparisonQuestion,
      idempotency_key: expect.any(String),
      conversation_id: id,
      context: { kind: "comparison", records: [eastDeal.ref, second] },
    })),
  );
});

test("A Doc live read started before a save keeps the new receipt visible", async (t) => {
  const proposal = {
    ...answeredTurn,
    idempotency_key: answeredTurn.id,
    answer: { ...answeredTurn.answer, proposal: { kind: "note", target: deal, text: "An example note" } },
  };
  const working = {
    ...answeredTurn,
    id: savedId,
    idempotency_key: savedId,
    position: 2,
    question: "Check the lease.",
    state: "working",
    answer: null,
  };
  const receipt = { kind: "note", id: savedId, href: deal.href };
  const staleRead = Promise.withResolvers<void>();
  const nextRead = Promise.withResolvers<void>();
  let hold = false;
  let reads = 0;
  let saved = false;
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath: {
        const snapshot = { ...proposal, confirmation: saved ? receipt : null };
        if (hold) {
          reads += 1;
          await (reads === 1 ? staleRead.promise : nextRead.promise);
        }
        return Response.json({ conversation, turns: [snapshot, working] });
      }
      case confirmationPath:
        saved = true;
        return Response.json({ result: receipt });
      default:
        return Response.json({}, { status: 404 });
    }
  });
  try {
    await pausedClock(page, new Date(created_at));
    const live = await docSocket(page);
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const save = page.getByRole("button", { name: "Confirm", exact: true });
    await expect(save).toBeVisible();
    hold = true;
    await live.notice();
    await expect.poll(() => reads).toBe(1);
    await save.click();
    const savedNote = page.getByText("Saved note on", { exact: false });
    await expect(savedNote).toBeVisible();
    staleRead.resolve();
    await expect.poll(() => reads).toBe(2);
    await expect(savedNote).toBeVisible();
    await expect(save).toHaveCount(0);
  } finally {
    staleRead.resolve();
    nextRead.resolve();
  }
});

test("A failed answer has its Retry on the same line, and a short chat starts at the top", async (t) => {
  const { page, origin } = await docChatFixture(
    t,
    (request) =>
      new URL(request.url).pathname === "/api/engine/doc/conversations"
        ? Response.json({ conversations: [conversation], next_before: null })
        : Response.json({
            conversation,
            turns: [{ ...answeredTurn, idempotency_key: id, state: "failed", answer: null }],
          }),
    undefined,
    { viewport: { width: 1440, height: 900 }, hasTouch: false },
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const failed = page.getByText("Doc couldn’t answer.");
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible();
  const line = await failed.boundingBox();
  const button = await retry.boundingBox();
  const pane = await page.locator(".doc-chat__scroll").boundingBox();
  assert.ok(line && button && pane);
  assert.ok(button.y < line.y + line.height && button.y + button.height > line.y, "Retry shares the failed line");
  assert.ok(button.x - (line.x + line.width) < 80, "Retry sits next to the failed line, not at the far edge");
  const asking = await page.locator(".doc-chat__speaker").first().boundingBox();
  assert.ok(asking && asking.y - pane.y < 24, "a short chat starts at the top of the conversation");
});

test("On a phone the chats slide in over the conversation and close from the dimmed side", async (t) => {
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] }),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const answer = page.getByText(answeredTurn.answer.text);
  await expect(answer).toBeVisible();
  const chat = page.getByRole("link", { name: new RegExp(`^${question}`) });
  await expect(chat).toBeHidden();
  const before = await answer.boundingBox();
  const toggle = page.getByRole("button", { name: "Recent chats", exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(chat).toBeFocused();
  const panel = await page.getByRole("complementary", { name: "Chats" }).boundingBox();
  assert.ok(
    panel && panel.x === 0 && panel.width < 390,
    `the chats cover the left at ${panel?.x}, ${panel?.width}px wide`,
  );
  assert.deepEqual(await answer.boundingBox(), before, "the conversation stays where it was under the chats");
  await page.mouse.click(385, 400);
  await expect(chat).toBeHidden();
  await expect(toggle).toBeFocused();
});

test("On a phone the open chats keep Tab inside them and close on Escape wherever focus is", async (t) => {
  let listArrives!: () => void;
  const listSent = new Promise<void>((resolve) => {
    listArrives = resolve;
  });
  const { page, origin } = await docChatFixture(t, async (request) => {
    if (new URL(request.url).pathname !== "/api/engine/doc/conversations") {
      return Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] });
    }
    await listSent;
    return Response.json({ conversations: [conversation], next_before: id });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const toggle = page.getByRole("button", { name: "Recent chats", exact: true });
  // The partner opens the chats before the list has arrived.
  await toggle.click();
  listArrives();
  const list = page.getByRole("complementary", { name: "Chats" });
  const chat = list.getByRole("link", { name: new RegExp(`^${question}`) });
  const older = list.getByRole("button", { name: "Older chats" });
  const search = list.getByRole("searchbox", { name: "Search chats" });
  await expect(chat).toBeFocused();
  await expect(older).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(list.getByRole("button", { name: "Chat actions" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(older).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(older).toBeFocused();
  await older.evaluate((element) => element.blur());
  await page.keyboard.press("Escape");
  await expect(chat).toBeHidden();
  await expect(toggle).toBeFocused();
});

test("On a phone Older chats keeps focus when the page it loads holds the current chat", async (t) => {
  const newer = { ...conversation, id: "00000000-0000-4000-8000-000000000003", title: "A newer question" };
  let chatArrives!: () => void;
  const chatSent = new Promise<void>((resolve) => {
    chatArrives = resolve;
  });
  const { page, origin } = await docChatFixture(t, async (request) => {
    const url = new URL(request.url);
    if (url.pathname !== "/api/engine/doc/conversations") {
      await chatSent;
      return Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] });
    }
    return Response.json(
      url.searchParams.has("before")
        ? { conversations: [conversation], next_before: id }
        : { conversations: [newer], next_before: newer.id },
    );
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  const list = page.getByRole("complementary", { name: "Chats" });
  const older = list.getByRole("button", { name: "Older chats" });
  // Older chats waits while the current chat is still loading, and looks it.
  await expect(older).toBeDisabled();
  await expect(older).toHaveCSS(
    "color",
    await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = "var(--fg-4)";
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }),
  );
  await expect(older).toHaveCSS("cursor", "default");
  chatArrives();
  await expect(older).toBeEnabled();
  await expect(older).toHaveCSS("opacity", "1");
  await older.focus();
  await page.keyboard.press("Enter");
  await expect(list.getByRole("link", { name: new RegExp(`^${question}`) })).toBeVisible();
  await expect(older).toBeEnabled();
  await expect(older).toBeFocused();
});

test("A first-time partner on a phone sees no conversations yet and can send a first question", async (t) => {
  const { page, origin } = await docChatFixture(t, async (request) =>
    new URL(request.url).pathname === "/api/engine/doc/turns"
      ? Response.json({
          conversation_id: id,
          turn: { ...answeredTurn, idempotency_key: (await request.json()).idempotency_key },
        })
      : Response.json({ conversations: [], next_before: null }),
  );
  await page.goto(`${origin}/doc-chats?mode=live`);
  await expect(page.getByText("What do you need?")).toBeVisible();
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await expect(page.getByText("No conversations yet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("No conversations yet")).toBeHidden();
  await page.getByLabel("Question for Doc").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(page.getByText("What do you need?")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(question, { useInnerText: true });
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await expect(page.getByRole("link", { name: question })).toBeVisible();
  await expect(page.getByText("No conversations yet")).toHaveCount(0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test("Enter sends a Doc question once and Shift+Enter starts a new line", async (t) => {
  const asks: { question: string; idempotency_key: string }[] = [];
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const { page, origin } = await docChatFixture(t, async (request) => {
    if (new URL(request.url).pathname !== "/api/engine/doc/turns")
      return Response.json({ conversations: [], next_before: null });
    const ask = await request.json();
    asks.push(ask);
    await answered;
    return Response.json({ conversation_id: id, turn: { ...answeredTurn, idempotency_key: ask.idempotency_key } });
  });
  await page.goto(`${origin}/doc-chats?mode=live`);
  const composer = page.getByLabel("Question for Doc");
  await expect(composer).toBeEnabled();

  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  await composer.fill("   ");
  await composer.press("Enter");
  await expect(composer).toHaveValue("   ");

  await composer.fill("First line");
  await composer.press("Shift+Enter");
  await composer.pressSequentially("second line");
  await expect(composer).toHaveValue("First line\nsecond line");

  const composingEnterKept = await composer.evaluate((field) =>
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }),
    ),
  );
  assert.equal(composingEnterKept, true);

  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await composer.evaluate((field) => {
    for (let press = 0; press < 2; press++)
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await expect(page.getByText("Sending question…")).toBeVisible();
  await page.keyboard.press("Enter");
  answer();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(composer).toHaveValue("");
  assert.deepEqual(
    asks.map((ask) => ask.question),
    ["First line\nsecond line"],
  );
});

test("A new chat asks its question right above the typing box; the box grows and counts only from 3,500 characters", async (t) => {
  const { page, origin } = await docChatFixture(
    t,
    async (request) =>
      new URL(request.url).pathname === "/api/engine/doc/turns"
        ? Response.json({
            conversation_id: id,
            turn: { ...answeredTurn, idempotency_key: (await request.json()).idempotency_key },
          })
        : Response.json({ conversations: [], next_before: null }),
    undefined,
    { viewport: { width: 1440, height: 772 } },
  );
  await page.goto(`${origin}/doc-chats?mode=live`);
  const box = page.getByLabel("Question for Doc");
  const card = page.locator(".doc-chat__composer");
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(box).toHaveAttribute("placeholder", "Ask Doc");
  const [hello, empty] = await Promise.all([page.getByText("What do you need?").boundingBox(), card.boundingBox()]);
  assert.ok(hello && empty, "the new chat shows its line and the typing box");
  const gap = empty.y - (hello.y + hello.height);
  assert.ok(gap >= 0 && gap <= 24, `What do you need? sits right above the box, ${gap}px away`);
  assert.ok(hello.height >= 28, `What do you need? reads larger than body text at ${hello.height}px`);
  const accent = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.background = "var(--accent)";
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  await expect(send).toHaveText("Send");
  await expect(send).toHaveCSS("border-radius", /^(9999px|50%)$/);
  const disc = await send.boundingBox();
  assert.ok(disc && Math.abs(disc.width - disc.height) <= 0.5, "Send is a round button");
  await expect(send).not.toHaveCSS("background-color", accent);
  await box.fill("Which deals close this month?");
  await expect(send).toHaveCSS("background-color", accent);
  await box.fill("");

  const height = async () => (await box.boundingBox())?.height ?? 0;
  await box.fill("One line");
  const oneLine = await height();
  await box.fill("Line one\nLine two\nLine three\nLine four");
  assert.ok((await height()) > oneLine * 3, "the box grows as lines are added");

  const count = page.getByText("/ 4,000");
  await box.fill("a".repeat(3499));
  await expect(count).toHaveCount(0);
  await expect(box).not.toHaveAttribute("aria-describedby");
  await box.fill("a".repeat(3500));
  await expect(count).toHaveText("3,500 / 4,000");
  await expect(box).toHaveAccessibleDescription("3,500 / 4,000");
  await expect(send).toBeEnabled();
  await box.fill("a".repeat(4001));
  await expect(count).toHaveText("4,001 / 4,000");
  await expect(send).toBeDisabled();
  const colorOf = (locator: typeof count) => locator.evaluate((node) => getComputedStyle(node).color);
  await box.fill("a".repeat(3500));
  const quiet = await colorOf(count);
  await box.fill("a".repeat(4001));
  assert.notEqual(await colorOf(count), quiet, "past 4,000 characters the count turns red");

  await box.fill(Array.from({ length: 60 }, (_, line) => `Line ${line}`).join("\n"));
  const cap = 0.4 * 772;
  const capped = await box.evaluate((node) => ({ client: node.clientHeight, scroll: node.scrollHeight }));
  assert.ok(capped.client <= cap + 1, `the box stops growing at 40% of the screen, at ${capped.client}`);
  assert.ok(capped.scroll > capped.client, "past the cap the text scrolls inside the box");

  await box.fill("a");
  const idleSend = await send.evaluate((button) => getComputedStyle(button).backgroundColor);
  await send.hover();
  await expect.poll(() => send.evaluate((button) => getComputedStyle(button).backgroundColor)).not.toBe(idleSend);

  await box.fill(question);
  await send.click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(box).toHaveAttribute("placeholder", "Ask Doc · type / for quick actions");
  const docked = await card.boundingBox();
  assert.ok(
    // The Mac's status line and the shell's 24px status line sit under the box.
    docked && 772 - (docked.y + docked.height) < 44 + 24,
    `after the first question the box sits at the bottom, at ${docked?.y}`,
  );
  await page.setViewportSize({ width: 320, height: 568 });
  const hint = await box.evaluate((node) => {
    const style = getComputedStyle(node);
    const line = parseFloat(style.lineHeight);
    const pad = parseFloat(style.paddingBlockStart) + parseFloat(style.paddingBlockEnd);
    return { height: node.clientHeight, oneLine: Math.max(parseFloat(style.minBlockSize), line + pad) };
  });
  assert.ok(hint.height <= hint.oneLine + 1, `the hint stays on one line at 320px: ${hint.height}px`);
});

test("On a phone the typing box stays just above the bottom menu in a long chat", async (t) => {
  const turns = Array.from({ length: 8 }, (_, index) => ({
    ...answeredTurn,
    id: `00000000-0000-4000-8000-${String(400 + index).padStart(12, "0")}`,
    position: index + 1,
    idempotency_key: id,
    answer: { ...answeredTurn.answer, text: `Example answer ${index + 1}.\nIt has a second line.\nAnd a third.` },
  }));
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({ conversation, turns }),
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText("Example answer 8.", { exact: false })).toBeAttached();
  const shareButton = page.getByRole("button", { name: "Share read-only copy" });
  await expect(page.getByRole("button", { name: "Add lead jobs" })).toBeVisible();
  assert.deepEqual(
    await shareButton.evaluate((button) => {
      const { left, right } = button.getBoundingClientRect();
      const tools = button.closest("#appToolsSlot");
      if (!tools) throw Error("Expected Share in the conversation toolbar");
      const toolbar = tools.getBoundingClientRect();
      return {
        fullyVisible: left >= Math.max(0, toolbar.left) && right <= Math.min(innerWidth, toolbar.right),
        toolbarOverflow: tools.scrollWidth - tools.clientWidth,
        viewportOverflow: document.documentElement.scrollWidth - innerWidth,
      };
    }),
    { fullyVisible: true, toolbarOverflow: 0, viewportOverflow: 0 },
  );
  const menu = page.getByRole("navigation", { name: "Phone navigation" });
  for (const top of [0, 1e6]) {
    await page.evaluate((y) => scrollTo(0, y), top);
    const [card, bar] = await Promise.all([page.locator(".doc-chat__composer").boundingBox(), menu.boundingBox()]);
    assert.ok(
      // The shell's 24px status line sits between the box and the menu.
      card && bar && card.y + card.height <= bar.y && bar.y - (card.y + card.height) <= 24 + 12,
      `the box ends at ${card && card.y + card.height}, the menu starts at ${bar?.y}`,
    );
  }
  const field = page.getByLabel("Question for Doc");
  for (const focused of [false, true]) {
    if (focused) await field.focus();
    await page.evaluate((y) => scrollTo(0, y), 1e6);
    const card = await page.locator(".doc-chat__dock").boundingBox();
    assert.ok(card, "the typing box is on screen");
    const gap = await page.evaluate(({ x, y }) => !document.elementFromPoint(x, y)?.closest(".doc-chat__scroll"), {
      x: card.x + 2,
      y: card.y + card.height + 6,
    });
    assert.ok(gap, `nothing scrolls into view below the box${focused ? " while it is focused" : ""}`);
  }
  // F09: the conversation scrolls inside itself, each side of a turn names its speaker, and sharing sits above the turns.
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true);
  const pane = page.locator(".doc-chat__scroll");
  assert.equal(await pane.evaluate((node) => node.scrollHeight > node.clientHeight), true);
  await expect(page.locator(".doc-chat__turns > li").last().locator(".doc-chat__speaker")).toHaveText(["You", "Doc"]);
  const [share, scroll] = await Promise.all([shareButton.boundingBox(), pane.boundingBox()]);
  assert.ok(
    share && scroll && share.y + share.height <= scroll.y,
    "sharing sits in the toolbar above the conversation",
  );
});

for (const [status, line] of [
  ["ready", "Doc is ready on your Mac."],
  ["not_set_up", "Doc isn't set up on your Mac yet."],
  ["mac_off", "Doc answers when your Mac is on."],
  ["signed_out", "On the Mac that runs Doc, sign in again to the AI app Doc was set up with."],
  ["plan_limited", "Doc is paused until your model's plan resets."],
] as const) {
  test(`Under the typing box one line gives the Mac's status: ${status}`, async (t) => {
    const { page, origin } = await docChatFixture(
      t,
      (request) =>
        new URL(request.url).pathname === "/api/engine/doc/link"
          ? Response.json({ status })
          : Response.json({ conversations: [], next_before: null }),
      undefined,
      { viewport: { width: 1440, height: 772 } },
    );
    await page.goto(`${origin}/doc-chats?mode=live`);
    const mac = page.locator(".doc-chat__dock > p.doc-chat__mac");
    await expect(mac).toHaveText(status === "not_set_up" ? `${line} Set up in Settings` : line);
    const [box, under] = await Promise.all([page.locator(".doc-chat__composer").boundingBox(), mac.boundingBox()]);
    assert.ok(box && under && under.y >= box.y + box.height, "the line sits under the typing box");
    const dot = await mac.evaluate((element) => ({
      dot: getComputedStyle(element, "::before").backgroundColor,
      text: getComputedStyle(element).color,
    }));
    assert.equal(dot.dot === dot.text, status !== "ready", "ready has the green dot and every other status a grey one");
    if (status === "not_set_up")
      await expect(mac.getByRole("link", { name: "Set up in Settings" })).toHaveAttribute("href", "/settings");
    await page.setViewportSize({ width: 390, height: 844 });
    if (status === "ready") await expect(mac).toBeHidden();
    else await expect(mac).toBeVisible();
  });
}

test("Doc uses the engine's model and waiting code on screen", async (t) => {
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/link")
      return Response.json({ status: "mac_off", readiness_code: "doc_signed_out", backend: "codex" });
    if (path === `/api/engine/doc/conversations/${id}`)
      return Response.json({
        conversation,
        turns: [
          { ...queuedTurn, waiting_reason: "old wording", waiting_reason_code: "doc_plan_limit", backend: "claude" },
        ],
      });
    return Response.json({ conversations: [conversation], next_before: null });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText("Doc is paused until your Claude Code plan resets.")).toBeVisible();
  await expect(page.getByText("Sign in to Codex on your Mac.")).toBeVisible();
});

test("Doc shows the chat startup blocker and names the plan with its reset time", async (t) => {
  const reason = "Doc link needs a Mac without managed Codex settings.";
  const { page, origin } = await docChatFixture(t, (request) => {
    if (new URL(request.url).pathname === "/api/engine/doc/link")
      return Response.json({ status: "unavailable", readiness_code: "doc_unavailable", provider: "codex", reason });
    if (new URL(request.url).pathname === `/api/engine/doc/conversations/${id}`)
      return Response.json({
        conversation,
        turns: [
          {
            ...queuedTurn,
            waiting_reason: "old wording",
            waiting_reason_code: "doc_plan_limit",
            waiting_provider: "codex",
            waiting_resets_at: "2100-01-01T00:05:00Z",
          },
        ],
      });
    return Response.json({ conversations: [conversation], next_before: null });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(reason, { exact: true })).toBeVisible();
  await expect(page.getByText(/Doc is paused until your Codex plan resets at \d+:\d+ [AP]M\./)).toBeVisible();
});

test("A conversation accepts a future backend and uses neutral waiting text", async (t) => {
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === `/api/engine/doc/conversations/${id}`)
      return Response.json({
        conversation,
        turns: [
          { ...queuedTurn, waiting_reason: "old text", waiting_reason_code: "doc_signed_out", backend: "future" },
        ],
      });
    return Response.json({ conversations: [conversation], next_before: null });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(
    page.getByText("On the Mac that runs Doc, sign in again to the AI app Doc was set up with."),
  ).toBeVisible();
});

test("A sent question accepts a future backend", async (t) => {
  const { page, origin } = await docChatFixture(t, async (request) => {
    if (new URL(request.url).pathname === "/api/engine/doc/turns") {
      const ask = await request.json();
      return Response.json({
        conversation_id: id,
        turn: { ...answeredTurn, idempotency_key: ask.idempotency_key, backend: "future" },
      });
    }
    return Response.json({ conversations: [], next_before: null });
  });
  await page.goto(`${origin}/doc-chats?mode=live`);
  await page.getByLabel("Question for Doc").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
});

test("The Mac status line shows nothing when its read fails and reads again when a waiting question is answered", async (t) => {
  let answer = false;
  let linkReads = 0;
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/link":
          linkReads++;
          return linkReads === 1
            ? new Response(null, { status: 503 })
            : Response.json({ status: answer ? "ready" : "mac_off" });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        default:
          return Response.json({
            conversation,
            turns: [answer ? answered : { ...queuedTurn, waiting_reason: "Doc answers when your Mac is on." }],
          });
      }
    },
    undefined,
    { viewport: { width: 1440, height: 772 } },
  );
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const mac = page.locator(".doc-chat__dock > p.doc-chat__mac");
  await expect(page.getByText("Doc answers when your Mac is on.")).toBeVisible();
  await expect.poll(() => linkReads).toBe(1);
  await expect(mac).toHaveCount(0);
  answer = true;
  await live.notice();
  await expect(page.getByText(answered.answer.text)).toBeVisible();
  await expect(mac).toHaveText("Doc is ready on your Mac.");
  assert.equal(linkReads, 2);
});

test("The Mac status line reads again when a follow-up comes back already answered", async (t) => {
  const followUp = {
    ...answeredTurn,
    id: "00000000-0000-4000-8000-000000000003",
    idempotency_key: "00000000-0000-4000-8000-000000000004",
    position: 2,
    question: "Any follow-ups?",
  };
  let asked = false;
  let linkReads = 0;
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/link":
          linkReads++;
          return Response.json({ status: asked ? "ready" : "mac_off" });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case "/api/engine/doc/turns":
          asked = true;
          return Response.json({ conversation_id: id, turn: followUp }, { status: 202 });
        default:
          return Response.json({ conversation, turns: asked ? [answered, followUp] : [answered] });
      }
    },
    undefined,
    { viewport: { width: 1440, height: 772 } },
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const mac = page.locator(".doc-chat__dock > p.doc-chat__mac");
  await expect(mac).toHaveText("Doc answers when your Mac is on.");
  await page.getByLabel("Question for Doc").fill(followUp.question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(mac).toHaveText("Doc is ready on your Mac.");
  assert.equal(linkReads, 2);
});

for (const path of [`/doc-chats?id=${id}`, `/doc/conversations/${id}/turns/${id}`]) {
  test(`An unavailable legacy link offers a new chat: ${path}`, async (t) => {
    const { page, origin } = await docChatFixture(t, (request) =>
      new URL(request.url).pathname === "/api/engine/doc/conversations"
        ? Response.json({ conversations: [], next_before: null })
        : Response.json({}, { status: 404 }),
    );
    await page.goto(`${origin}${path}${path.includes("?") ? "&" : "?"}mode=live`);
    await expect(page.locator("#main").getByRole("status")).toHaveText("This older conversation wasn't kept");
    await page.getByRole("link", { name: "New chat" }).click();
    await expect(page.getByLabel("Question for Doc")).toBeEnabled();
  });
}

test("A phone chat row shows both its latest message time and its attention mark", async (t) => {
  const chat = {
    ...conversation,
    title: "Which example deals are waiting on the new lease draft?",
    last_message_at: "2026-11-25T17:05:00Z",
    state: "waiting_ok",
  };
  const { page, origin } = await docChatFixture(
    t,
    () =>
      Response.json({
        conversations: [
          chat,
          {
            id: "00000000-0000-4000-8000-000000000055",
            title: "An older example",
            created_at: "2025-12-30T18:00:00Z",
            state: "waiting_ok",
          },
        ],
        next_before: null,
      }),
    undefined,
    { hasTouch: true },
  );
  await pausedClock(page, new Date("2026-11-25T18:00:00Z"));
  await page.goto(`${origin}/doc-chats?mode=live`);
  await page.getByRole("button", { name: "Recent chats" }).tap();
  const row = page.getByRole("link", { name: new RegExp(chat.title.replace("?", "")) });
  await expect(row.locator("time")).toHaveText("11:05a", { useInnerText: true });
  const older = page.getByRole("link", { name: /^An older example/ });
  await expect(older.locator("time")).toHaveText("12/30/25", { useInnerText: true });
  await expect(older.getByText("Needs your input")).toHaveCount(1);
  await expect(row.getByText("Needs your input")).toHaveCount(1);
  const fit = await row.evaluate((link) => {
    const name = link.querySelector(".doc-chat__chat-name");
    const title = name?.getBoundingClientRect();
    const time = link.querySelector("time")?.getBoundingClientRect();
    const row = link.getBoundingClientRect();
    return (
      name &&
      title &&
      time &&
      name.scrollHeight <= name.clientHeight &&
      row.height >= 44 &&
      title.right <= time.left &&
      time.right <= row.right
    );
  });
  assert.equal(fit, true, "the whole title, time and mark fit in a full-size row");
  assert.equal((await older.boundingBox())?.height, 44, "a short title still fits in one line");
});

for (const followUp of [false, true]) {
  test(`The record picker sends the selected lead with a ${followUp ? "follow-up" : "new"} question`, async (t) => {
    const lead = { kind: "lead", id: "00000000-0000-4000-8000-000000000044" };
    const asks: unknown[] = [];
    const nextAt = "2026-01-02T00:00:00Z";
    const nextId = "00000000-0000-4000-8000-000000000055";
    const newer = { id: nextId, title: "Newer chat", created_at: nextAt };
    const { page, origin } = await docChatFixture(
      t,
      async (request) => {
        const url = new URL(request.url);
        switch (url.pathname) {
          case "/api/engine/doc/conversations":
            return Response.json({ conversations: followUp ? [newer, conversation] : [], next_before: null });
          case `/api/engine/doc/conversations/${id}`:
            return Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] });
          case "/api/engine/doc/records":
            assert.equal(url.searchParams.get("query"), "Example Dental");
            return Response.json({ records: [{ ref: lead, label: "Example Dental", city: "Example City" }] });
          case "/api/engine/doc/turns": {
            const ask = await request.json();
            asks.push(ask);
            return Response.json({
              conversation_id: id,
              turn: {
                ...answeredTurn,
                id: nextId,
                position: followUp ? 2 : 1,
                created_at: nextAt,
                state: "queued",
                answer: null,
                idempotency_key: ask.idempotency_key,
                question: ask.question,
                context: ask.context,
              },
            });
          }
          default:
            return new Response(null, { status: 404 });
        }
      },
      undefined,
      { hasTouch: !followUp, ...(followUp && { viewport: { width: 1280, height: 640 } }) },
    );
    await page.goto(`${origin}/doc-chats?mode=live${followUp ? `&chat=${id}` : ""}`);
    const picker = page.getByRole("button", { name: "Point Doc at a record" });
    await picker.click();
    const search = page.getByRole("searchbox", { name: "Find a deal, lead or client" });
    await expect(search).toBeFocused();
    const bounds = await page.getByRole("dialog").boundingBox();
    assert.ok(bounds && bounds.width <= (followUp ? 480 : 390), `Record picker is ${bounds?.width}px wide`);
    await search.fill("Example Dental");
    await page.getByRole("button", { name: /Example Dental.*Lead.*Example City/ }).click();
    const chip = page.getByRole("button", { name: "Remove Example Dental" });
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(chip).toHaveCount(0);
    await picker.click();
    await search.fill("Example Dental");
    await page.getByRole("button", { name: /Example Dental.*Lead.*Example City/ }).click();
    await page.getByLabel("Question for Doc").fill("What is next?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(chip).toHaveCount(0);
    expect(asks).toEqual([
      {
        question: "What is next?",
        idempotency_key: expect.any(String),
        ...(followUp && { conversation_id: id }),
        context: lead,
      },
    ]);
    if (followUp) {
      const row = page.getByRole("complementary", { name: "Chats" }).locator("li").first();
      await expect(row.getByRole("link", { name: /^Which example deals/ })).toBeVisible();
      await expect(row.locator("time")).toHaveAttribute("datetime", nextAt);
      await expect(row.getByText("Doc is working")).toHaveCount(1);
    }
  });
}

test("Deal follow-up launch sends the exact subject and workflow", async (t) => {
  const context = { kind: "deal", id, workflow: "deal_follow_up" };
  const asks: unknown[] = [];
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [], next_before: null });
      case "/api/engine/doc/turns": {
        const ask = await request.json();
        asks.push(ask.context);
        return Response.json({
          conversation_id: id,
          turn: { ...answeredTurn, context, idempotency_key: ask.idempotency_key },
        });
      }
      default:
        return new Response(null, { status: 404 });
    }
  });
  await page.goto(`${origin}/doc-chats?mode=live&deal=${id}&workflow=deal_follow_up`);
  await expect(page.getByLabel("Question for Doc")).toHaveValue("What needs attention on this deal?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => asks).toEqual([context]);
});

for (const width of [390, 1280]) {
  test(`deal choices and approved Knowledge open exact sources at ${width}px`, async (t) => {
    const first = "00000000-0000-4000-8000-000000000021";
    const second = "00000000-0000-4000-8000-000000000022";
    const third = "00000000-0000-4000-8000-000000000023";
    const deal = (id: string, phase: string, owner: string) => ({
      ref: { kind: "deal", id },
      label: "Example Cedar Lease",
      phase,
      owner,
      href: `/deals?deal=${id}`,
    });
    const clarification = {
      ...answeredTurn,
      answer: {
        kind: "clarification",
        text: "Which lease?",
        proposal: null,
        sources: [deal(first, "Pending", "Joe"), deal(second, "Closed", "Dell"), deal(third, "Pending", "Joe")],
      },
      idempotency_key: id,
    };
    const answer = {
      ...answeredTurn,
      id: third,
      position: 2,
      idempotency_key: third,
      answer: {
        kind: "answer",
        text: "The lease is pending.",
        proposal: null,
        sources: [
          deal(first, "Pending", "Joe"),
          {
            ref: { kind: "knowledge", id: second },
            label: "Example follow-up",
            version: 2,
            href: `/api/engine/knowledge/${second}/2`,
          },
        ],
      },
    };
    const { page, origin } = await docChatFixture(
      t,
      (request) =>
        new URL(request.url).pathname === "/api/engine/doc/conversations"
          ? Response.json({ conversations: [conversation], next_before: null })
          : Response.json({ conversation, turns: [clarification, answer] }),
      undefined,
      { viewport: { width, height: 844 } },
    );
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const matches = page.getByRole("list", { name: "Matches" });
    await expect(matches.getByRole("link", { name: "Example Cedar Lease · Pending · Joe · Option 1" })).toHaveAttribute(
      "href",
      `/deals?deal=${first}`,
    );
    await expect(matches.getByRole("link", { name: "Example Cedar Lease · Closed · Dell" })).toHaveAttribute(
      "href",
      `/deals?deal=${second}`,
    );
    await expect(matches.getByRole("link", { name: "Example Cedar Lease · Pending · Joe · Option 2" })).toHaveAttribute(
      "href",
      `/deals?deal=${third}`,
    );
    await expect(page.getByRole("link", { name: "Example follow-up · Version 2" })).toHaveAttribute(
      "href",
      `/knowledge?item=${second}&version=2`,
    );
  });
}

test("A match chip shows the city and deal count and opens the exact record", async (t) => {
  const href = `/clients?record=${id}`;
  const turn = {
    ...answeredTurn,
    idempotency_key: id,
    answer: {
      kind: "clarification",
      text: "Which example client did you mean?",
      sources: [{ ref: { kind: "client", id }, label: "Example Client", href, city: "Example City", deal_count: 2 }],
      proposal: null,
    },
  };
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({ conversation, turns: [turn] }),
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByRole("link", { name: "Example Client · Example City · 2 deals" })).toHaveAttribute(
    "href",
    href,
  );
});

test("One sidebar read refreshes working chats from different pages", async (t) => {
  const first = { ...conversation, state: "working" };
  const second = {
    id: "00000000-0000-4000-8000-000000000055",
    title: "An older working chat",
    created_at: "2025-12-29T12:00:00Z",
    state: "working",
  };
  const reads: string[] = [];
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      const url = new URL(request.url);
      if (!url.pathname.startsWith("/api/engine/doc/conversations")) return new Response(null, { status: 404 });
      reads.push(url.pathname + url.search);
      if (url.pathname !== "/api/engine/doc/conversations") return new Response(null, { status: 404 });
      if (url.searchParams.has("before")) return Response.json({ conversations: [second], next_before: null });
      const ids = url.searchParams.get("ids")?.split(",");
      if (ids) {
        if (ids.length === 1 && ids[0] === first.id)
          return Response.json({ conversations: [first], next_before: null });
        assert.deepEqual(ids, [first.id, second.id]);
        return Response.json({
          conversations: [
            { ...first, state: "waiting_ok" },
            { ...second, state: null },
          ],
          next_before: null,
        });
      }
      return Response.json({ conversations: [first], next_before: first.id });
    },
    undefined,
    { viewport: { width: 1440, height: 900 } },
  );
  await pausedClock(page, new Date("2026-11-25T18:00:00Z"));
  const live = await docSocket(page, { autoHello: false });
  await page.goto(`${origin}/doc-chats?mode=live`);
  await expect(page.getByLabel("Question for Doc")).toBeEnabled();
  const initialMarkRead = page.waitForResponse(
    (response) => new URL(response.url()).searchParams.get("ids") === first.id,
  );
  await live.hello();
  await live.notice(first.id);
  await initialMarkRead;
  await page.getByRole("button", { name: "Older chats" }).click();
  const list = page.getByRole("complementary", { name: "Chats" });
  await expect(list.getByText("Doc is working", { exact: true })).toHaveCount(2);
  await live.notice(second.id);
  await expect(list.getByRole("link", { name: /Needs your input/ })).toHaveCount(1);
  await expect(list.getByText("Doc is working", { exact: true })).toHaveCount(0);
  assert.deepEqual(reads, [
    "/api/engine/doc/conversations",
    `/api/engine/doc/conversations?ids=${first.id}`,
    `/api/engine/doc/conversations?before=${first.id}`,
    `/api/engine/doc/conversations?ids=${encodeURIComponent([first.id, second.id].join(","))}`,
  ]);
});

test("Ask Doc waits to read the next sidebar batch until the tab is visible", async (t) => {
  const chats = Array.from({ length: 31 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    title: `Example working chat ${index + 1}`,
    created_at,
    state: "working",
  }));
  const firstBatch = Promise.withResolvers<void>();
  t.after(() => firstBatch.resolve());
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/api/engine/doc/conversations") return new Response(null, { status: 404 });
      const ids = url.searchParams.get("ids")?.split(",");
      if (!ids) return Response.json({ conversations: chats, next_before: null });
      if (ids.length === 30) await firstBatch.promise;
      const conversations = chats
        .filter((chat) => ids.includes(chat.id))
        .map((chat) => ({ ...chat, state: "waiting_ok" }));
      return Response.json({ conversations, next_before: null });
    },
    undefined,
    { viewport: { width: 1440, height: 900 } },
  );
  const setHidden = (hidden: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page, { autoHello: false });
  await page.goto(`${origin}/doc-chats?mode=live`);
  const list = page.getByRole("complementary", { name: "Chats" });
  const working = list.getByText("Doc is working", { exact: true });
  const attention = list.getByRole("link", { name: /Needs your input/ });
  await expect(working).toHaveCount(31);
  const reads = await page.evaluateHandle(() => {
    const original = window.fetch;
    const hiddenDuringReads: boolean[] = [];
    window.fetch = (input, init) => {
      if (String(input).startsWith("/api/engine/doc/conversations?ids=")) hiddenDuringReads.push(document.hidden);
      return original(input, init);
    };
    return hiddenDuringReads;
  });
  const started = page.waitForRequest((request) => new URL(request.url()).searchParams.has("ids"));
  await live.hello();
  await live.notice();
  await started;

  await page.evaluate(setHidden, true);
  firstBatch.resolve();
  await expect(attention).toHaveCount(30);
  assert.deepEqual(await reads.jsonValue(), [false]);
  await page.evaluate(setHidden, false);
  await expect(attention).toHaveCount(31);
  assert.deepEqual(await reads.jsonValue(), [false, false]);
  await reads.dispose();
});

for (const [width, height, hasTouch] of [
  [1280, 640, false],
  [390, 844, true],
] as const) {
  test(`Ask Doc saves the model choice and credits the answer at ${width}px`, async (t) => {
    const first = { provider: "codex", model: "example-codex", effort: "high" };
    const second = hasTouch ? null : { provider: "claude", model: null, effort: null };
    let choice: { first: object; second: object | null } = {
      first: { provider: "claude", model: null, effort: null },
      second: null,
    };
    const source = {
      ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000004" },
      label: "Example deal",
      href: "/deals/00000000-0000-4000-8000-000000000004",
    };
    const saved: unknown[] = [];
    const { page, origin } = await docChatFixture(
      t,
      async (request) => {
        switch (new URL(request.url).pathname) {
          case "/api/engine/doc/link":
            return Response.json({
              status: hasTouch && saved.length === 0 ? "signed_out" : "ready",
              backend: "codex",
              choice,
              providers: [
                {
                  provider: "codex",
                  readiness: "ready",
                  models: [{ id: "example-codex", label: "Example Codex", efforts: ["high"] }],
                },
                ...(!hasTouch ? [{ provider: "claude", readiness: "ready", models: [] }] : []),
              ],
            });
          case "/api/engine/doc/link/choice": {
            const { idempotency_key, ...change } = await request.json();
            assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            saved.push(change);
            choice = change;
            return Response.json({ choice });
          }
          case "/api/engine/doc/conversations":
            return Response.json({ conversations: [], next_before: null });
          case "/api/engine/doc/turns": {
            const ask = await request.json();
            assert.deepEqual(choice, { first, second });
            return Response.json({
              conversation_id: id,
              turn: {
                ...answeredTurn,
                question: ask.question,
                idempotency_key: ask.idempotency_key,
                answered_by: "codex",
                answer: { ...answeredTurn.answer, sources: [source] },
              },
            });
          }
          default:
            return new Response(null, { status: 404 });
        }
      },
      undefined,
      { viewport: { width, height }, hasTouch },
    );
    const url = `${origin}/doc-chats?mode=live`;
    await page.goto(url);
    const questionBox = page.getByRole("textbox", { name: "Question for Doc" });
    await questionBox.fill(question);
    const picker = page.getByRole("button", { name: "Choose Doc model" });
    const tools = page.locator(".doc-chat__composer .doc-chat__tools");
    await expect(tools.getByRole("button", { name: "Choose Doc model" })).toBeVisible();
    await expect(page.locator("#appToolsSlot .doc-chat__model-trigger")).toHaveCount(0);
    const [pickerBox, sendBox] = await Promise.all([
      picker.boundingBox(),
      page.getByRole("button", { name: "Send", exact: true }).boundingBox(),
    ]);
    assert.ok(pickerBox && sendBox, "the model and Send both show");
    assert.ok(
      Math.abs(pickerBox.y + pickerBox.height / 2 - (sendBox.y + sendBox.height / 2)) <= 1,
      "the model sits on Send's row",
    );
    assert.ok(sendBox.x - (pickerBox.x + pickerBox.width) <= 12, "the model sits right beside Send");
    assert.ok(sendBox.x + sendBox.width <= width, "Send stays on screen");
    if (hasTouch) assert.ok(pickerBox.height >= 44 && sendBox.height >= 44, "both are touch size");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    if (hasTouch) {
      const edges = await page.evaluate(() => {
        const box = document.querySelector("#docQuestion");
        const clip = document.querySelector(".doc-chat__tools > .doc-chat__icon:first-child");
        const glyph = clip?.querySelector("svg");
        if (!box || !clip || !glyph) throw Error("Missing the composer");
        return {
          text: box.getBoundingClientRect().left + parseFloat(getComputedStyle(box).paddingInlineStart),
          glyph: glyph.getBoundingClientRect().left,
          size: clip.getBoundingClientRect().toJSON(),
        };
      });
      assert.ok(
        Math.abs(edges.glyph - edges.text) <= 1,
        `the paperclip meets the text edge: ${edges.glyph - edges.text}px`,
      );
      assert.ok(edges.size.width >= 44 && edges.size.height >= 44, "the paperclip keeps a full tap target");
      await expect(page.getByText("Choose Codex before asking Doc.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
      await picker.tap({ timeout: 5000 });
    } else {
      await picker.click({ timeout: 5000 });
    }
    const dialog = page.getByRole("dialog", { name: "Choose Doc model" });
    await expect(dialog).toBeInViewport();
    await dialog.getByLabel("First provider").selectOption("codex");
    await dialog.getByLabel("First model").selectOption("example-codex");
    await dialog.getByLabel("First effort").selectOption("high");
    if (second) await dialog.getByLabel("Second provider").selectOption("claude");
    const save = dialog.getByRole("button", { name: "Save model choices" });
    if (hasTouch) await save.tap();
    else await save.click();
    await expect(dialog).toHaveCount(0);
    assert.deepEqual(saved, [{ first, second }]);
    await expect(picker).toHaveText("Example Codex");
    await expect(picker).toBeFocused();
    await page.reload();
    await expect(picker).toHaveText("Example Codex");
    await questionBox.fill(question);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Answered by Codex")).toHaveCount(0);
    await expect(page.getByRole("link", { name: source.label, exact: true })).toHaveAttribute("href", source.href);
  });
}

const editTurnId = "00000000-0000-4000-8000-000000000031";
const laterTurnId = "00000000-0000-4000-8000-000000000034";
const workingTurnId = "00000000-0000-4000-8000-000000000035";
const waitingTurnId = "00000000-0000-4000-8000-000000000036";
const originalQuestion = "Which suite should we tour?";
const revisedQuestion = "Which suite has room for a second operator?";
const laterQuestion = "What did we decide after the tour?";
const exampleDeal = { kind: "deal", id };
const exampleRecord = { ref: exampleDeal, label: "Example deal", href: `/deals/${id}` };
const originalNote = "Check whether the suite can fit two operators.";
const noteReceipt = { kind: "note", id: laterTurnId, href: exampleRecord.href };
const editPath = `/api/engine/doc/conversations/${id}/turns/${editTurnId}/edit`;
const firstToken = "a".repeat(64);
const freshToken = "b".repeat(64);
const workingQuestion = { id: workingTurnId, question: "Check the floor plan", state: "working" };
const waitingQuestion = { id: waitingTurnId, question: "Read the tour notes", state: "waiting" };

async function docEditFixture(
  t: TestContext,
  { width = 390, theme = "light", pending = false, finishes = false, retry = false } = {},
) {
  const earlier = { ...answeredTurn, idempotency_key: answeredTurn.id };
  const selected = {
    ...earlier,
    id: editTurnId,
    idempotency_key: editTurnId,
    position: 2,
    context: exampleDeal,
    question: originalQuestion,
    answer: { ...earlier.answer, text: "Tour the east suite first." },
  };
  const later = {
    ...selected,
    id: laterTurnId,
    idempotency_key: laterTurnId,
    position: 3,
    question: laterQuestion,
    answer: {
      ...earlier.answer,
      text: "The east suite stayed on the list.",
      proposal: { kind: "note", target: exampleRecord, text: originalNote },
    },
    confirmation: noteReceipt,
  };
  const editedChat = { ...conversation, id: editedChatId, title: revisedQuestion };
  let branch: typeof selected | undefined;
  let revisedFailed = false;
  const writes: { path: string; body: unknown }[] = [];
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (request.method === "POST") {
        const body = await request.json();
        writes.push({ path, body });
        if (path !== editPath) return Response.json({}, { status: 404 });
        assert.equal(new URL(request.url).searchParams.get("knowledge_draft"), "1");
        if (pending) {
          const review = (error: string, review_token: string, pending_turns: (typeof workingQuestion)[]) =>
            Response.json({ error, review_token, pending_turns }, { status: 409 });
          if (body.review_token === undefined)
            return review("turn_in_progress", firstToken, [workingQuestion, waitingQuestion]);
          if (body.review_token !== freshToken)
            return review(
              "version_conflict",
              freshToken,
              finishes ? [] : [workingQuestion, { ...waitingQuestion, question: "Read the updated tour notes" }],
            );
        }
        revisedFailed = retry && !branch;
        branch = {
          ...selected,
          id: editedTurnId,
          idempotency_key: body.idempotency_key,
          question: body.question,
          answer: { ...selected.answer, text: "The west suite has room for two." },
        };
        return revisedFailed
          ? Response.json(
              { conversation_id: editedChatId, turn: { ...branch, state: "queued", answer: null } },
              { status: 202 },
            )
          : Response.json({ conversation_id: editedChatId, turn: branch });
      }
      if (path === "/api/engine/doc/conversations") {
        return Response.json({
          conversations: branch ? [editedChat, conversation] : [conversation],
          next_before: null,
        });
      }
      if (path === `/api/engine/doc/conversations/${id}`) {
        const pendingTurns =
          pending && !(branch && finishes)
            ? [
                {
                  ...earlier,
                  ...workingQuestion,
                  state: branch ? "cancelled" : "working",
                  position: 4,
                  answer: null,
                },
                ...(!branch ? [{ ...earlier, ...waitingQuestion, position: 5, answer: null }] : []),
              ]
            : [];
        return Response.json({
          conversation,
          forked_from: null,
          turns: [earlier, selected, later, ...pendingTurns],
        });
      }
      if (path === `/api/engine/doc/conversations/${editedChatId}` && branch) {
        return Response.json({
          conversation: editedChat,
          forked_from: { conversation_id: id, turn_id: editTurnId, revised_turn_id: branch.id },
          turns: [earlier, revisedFailed ? { ...branch, state: "failed", answer: null } : branch],
        });
      }
      return Response.json({}, { status: 404 });
    },
    undefined,
    { viewport: { width, height: 844 } },
  );
  page.setDefaultTimeout(7000);
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  return { page, writes };
}

test("Doc question recall fills an empty composer with text alone", async (t) => {
  const { page, writes } = await docEditFixture(t);
  const composer = page.getByRole("textbox", { name: "Question for Doc" });
  await expect(composer).toBeEnabled();
  await composer.press("ArrowUp");
  await expect(composer).toHaveValue(laterQuestion, { timeout: 2500 });
  await expect(page.getByRole("button", { name: "Remove Example deal" })).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Conversation" }).getByText(laterQuestion, { exact: true }),
  ).toHaveCount(1);
  expect(writes).toHaveLength(0);
  await composer.fill("My unsent question");
  await composer.press("ArrowUp");
  await expect(composer).toHaveValue("My unsent question");
});

test("Doc historical edit opens a new version and keeps the previous version and save receipt", async (t) => {
  const { page, writes } = await docEditFixture(t, { retry: true });
  const receipt = page.getByRole("link", { name: "Example deal", exact: true });
  await expect(receipt).toHaveAttribute("href", noteReceipt.href);
  await page
    .locator("li")
    .filter({ has: page.getByText(originalQuestion, { exact: true }) })
    .getByRole("button", { name: "Edit from here" })
    .click({ timeout: 2500 });
  const edit = page.getByRole("dialog", { name: "Edit from here" });
  const revised = edit.getByRole("textbox", { name: "Revised question" });
  await expect(revised).toHaveValue(originalQuestion);
  await revised.fill(revisedQuestion);
  await edit.getByRole("button", { name: "Send revised question" }).click();
  await expect(page).toHaveURL(new RegExp(`chat=${editedChatId}$`));
  await expect(page.getByText(answeredTurn.answer.text, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("The west suite has room for two.")).toBeVisible();
  await expect(page.getByText(laterQuestion, { exact: true })).toHaveCount(0);
  const earlierVersion = page.getByRole("link", { name: "Open previous version" });
  await earlierVersion.click();
  await expect(page).toHaveURL(new RegExp(`chat=${id}$`));
  await expect(page.getByText(laterQuestion, { exact: true })).toBeVisible();
  await expect(receipt).toHaveAttribute("href", noteReceipt.href);
  await expect(page.getByText("Saved note on", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Recent chats" }).click();
  await page
    .getByRole("complementary", { name: "Chats" })
    .getByRole("link", { name: new RegExp(revisedQuestion.replace("?", "")) })
    .click();
  await expect(page).toHaveURL(new RegExp(`chat=${editedChatId}$`));
  await expect(page.getByText("The west suite has room for two.")).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual({
    path: editPath,
    body: { question: revisedQuestion, context: exampleDeal, idempotency_key: expect.any(String) },
  });
  assert.deepEqual(writes[1], writes[0]);
});

for (const width of [390, 1280, 1440]) {
  for (const theme of ["light", "dark"]) {
    test(`Doc pending edit reviews working and waiting questions at ${width}px in ${theme}`, async (t) => {
      const finishes = width === 1440 && theme === "dark";
      const { page, writes } = await docEditFixture(t, { width, theme, pending: true, finishes });
      const editButton = page
        .locator("li")
        .filter({ has: page.getByText(originalQuestion, { exact: true }) })
        .getByRole("button", { name: "Edit from here" });
      await expect(page.getByText(waitingQuestion.question, { exact: true })).toBeAttached({ timeout: 2500 });
      await editButton.click({ timeout: 2500 });
      const edit = page.getByRole("dialog", { name: "Edit from here" });
      const revised = edit.getByRole("textbox", { name: "Revised question" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(revised).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog.doc-chat__edit")).toHaveCount(0);
      await expect(editButton).toBeFocused();
      expect(writes).toHaveLength(0);
      await editButton.press("Enter");
      await revised.fill(revisedQuestion);
      await edit.getByRole("button", { name: "Send revised question" }).click();

      const review = edit.getByRole("heading", { name: "Review pending questions" });
      await expect(review).toBeFocused();
      await expect(edit.getByText(workingQuestion.question, { exact: false })).toBeVisible();
      await expect(edit.getByText(waitingQuestion.question, { exact: false })).toBeVisible();
      const retire = edit.getByRole("button", { name: "Stop pending questions and send" });
      const close = edit.getByRole("button", { name: "Cancel" });
      const bounds = await edit.boundingBox();
      const closeBounds = await close.boundingBox();
      const retireBounds = await retire.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
      assert.ok(closeBounds && retireBounds);
      assert.ok(closeBounds.y + closeBounds.height <= retireBounds.y);
      assert.ok(retireBounds.x >= bounds.x && retireBounds.x + retireBounds.width <= bounds.x + bounds.width);
      if (width === 390) assert.ok(closeBounds.height >= 44 && retireBounds.height >= 44);
      const firstWrite = writes[0];
      assert.deepEqual(writes, [firstWrite]);
      assert.equal(firstWrite?.path, editPath);
      expect(firstWrite?.body).toEqual({
        context: exampleDeal,
        idempotency_key: expect.any(String),
        question: revisedQuestion,
      });
      await page.keyboard.press("Enter");
      assert.equal(writes.length, 1);
      await retire.click();
      await expect(edit.getByText("Pending work changed. Review it again.")).toBeVisible();
      await expect(review).toBeFocused();
      if (finishes) {
        await expect(edit.getByText("No questions are pending.")).toBeVisible();
      } else {
        await expect(edit.getByText("Read the updated tour notes", { exact: false })).toBeVisible();
      }
      await expect(page).toHaveURL(new RegExp(`chat=${id}$`));
      assert.equal(writes.length, 2);
      await edit
        .getByRole("button", { name: finishes ? "Send revised question" : "Stop pending questions and send" })
        .click();
      await expect(page).toHaveURL(new RegExp(`chat=${editedChatId}$`));
      await expect(page.getByText("The west suite has room for two.")).toBeVisible();
      assert.deepEqual(writes.slice(1), [
        { path: editPath, body: { ...Object(firstWrite?.body), review_token: firstToken } },
        { path: editPath, body: { ...Object(firstWrite?.body), review_token: freshToken } },
      ]);
      if (!finishes) {
        await page.getByRole("link", { name: "Open previous version" }).click();
        await expect(page.getByText("Stopped", { exact: true })).toBeVisible();
        await expect(page.getByText(waitingQuestion.question, { exact: true })).toHaveCount(0);
      }
    });
  }
}

const liveTurn = { ...queuedTurn, idempotency_key: queuedTurn.id };
const liveAnswer = {
  ...liveTurn,
  state: "answered",
  answer: {
    ...answeredTurn.answer,
    sources: [{ ref: { kind: "deal", id }, label: "Example Dental", href: `/deals?deal=${id}` }],
  },
};
const partialText = "[Example](/deals) <strong>Still checking</strong>\n\n| A | B |\n| --- | --- |\n| 1 | 2 |";
type LiveTurn = Omit<typeof liveAnswer, "answer"> & {
  answer: typeof liveAnswer.answer | null;
  progress: { text: string; step: string | null } | null;
};

async function liveDocFixture(t: TestContext, { width = 390, theme = "light", state = "working" } = {}) {
  let current: LiveTurn = { ...liveTurn, state, progress: null };
  let waiting: LiveTurn | undefined;
  const history: LiveTurn[] = [];
  let editRaces = false;
  let stopRaces = false;
  let cancellationRequested = false;

  function settle(state: "answered" | "failed" | "cancelled") {
    current = { ...current, state, answer: state === "answered" ? liveAnswer.answer : null, progress: null };
    if (!waiting) return;
    history.push(current);
    current = { ...waiting, state: "queued" };
    waiting = undefined;
  }

  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations") {
        return Response.json({ conversations: [conversation], next_before: null });
      }
      if (path === detailPath) {
        return Response.json({ conversation, turns: [...history, current, ...(waiting ? [waiting] : [])] });
      }
      if (path === "/api/engine/doc/turns") {
        const body = await request.json();
        assert.equal(body.conversation_id, id);
        if (waiting) return Response.json({ error: "turn_waiting" }, { status: 409 });
        waiting = {
          ...liveTurn,
          ...waitingQuestion,
          idempotency_key: body.idempotency_key,
          position: current.position + 1,
          question: body.question,
          progress: null,
        };
        return Response.json({ conversation_id: id, turn: waiting }, { status: 202 });
      }
      if (path === `/api/engine/doc/turns/${waitingTurnId}/question`) {
        const body = await request.json();
        assert.deepEqual(body, { question: body.question });
        if (editRaces) settle("answered");
        if (!waiting) return Response.json({ error: "turn_started" }, { status: 409 });
        waiting = { ...waiting, question: body.question };
        return Response.json({ turn: waiting });
      }
      if (path === `/api/engine/doc/turns/${waitingTurnId}/cancel` && waiting) {
        assert.deepEqual(await request.json(), {});
        const removed = { ...waiting, state: "cancelled" };
        waiting = undefined;
        return Response.json({ turn: removed });
      }
      if (path === `/api/engine/doc/turns/${liveTurn.id}/cancel`) {
        assert.deepEqual(await request.json(), {});
        cancellationRequested = true;
        if (stopRaces) {
          settle("answered");
          return Response.json({ error: "turn_finished" }, { status: 409 });
        }
        if (current.state === "queued") settle("cancelled");
        return Response.json({ turn: current });
      }
      return Response.json({}, { status: 404 });
    },
    undefined,
    { viewport: { width, height: 844 } },
  );
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  await pausedClock(page, new Date(created_at));
  const url = `${origin}/doc-chats?mode=live&chat=${id}`;
  const live = await docSocket(page);
  await page.goto(url);
  return {
    page,
    live,
    url,
    settle,
    setProgress(text: string) {
      current = { ...current, progress: { text, step: "Looking up Example Dental" } };
    },
    raceEdit() {
      editRaces = true;
    },
    raceStop() {
      stopRaces = true;
    },
    get cancellationRequested() {
      return cancellationRequested;
    },
  };
}

for (const width of [390, 1280, 1440]) {
  for (const theme of ["light", "dark"]) {
    test(`Doc live progress stays plain text at ${width}px in ${theme}`, async (t) => {
      const fixture = await liveDocFixture(t, { width, theme });
      const { page } = fixture;
      const turn = page.locator(".doc-chat__turns > li");
      const working = turn.getByText(/^Doc is working · /);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(working).toBeVisible({ timeout: 2500 });
      fixture.setProgress("");
      await fixture.live.notice();
      await expect(turn.getByText(/^Looking up Example Dental · /)).toBeVisible({ timeout: 2500 });

      fixture.setProgress(partialText);
      await fixture.live.notice();
      await expect(turn.getByText(partialText, { exact: true })).toBeVisible({ timeout: 2500 });
      await expect(turn.getByRole("link")).toHaveCount(0);
      await expect(turn.getByRole("list", { name: "Sources" })).toHaveCount(0);
      await expect(turn.getByRole("button", { name: /Confirm/ })).toHaveCount(0);
      await expect(turn.locator("strong, figure, table")).toHaveCount(0);
      await expect(working).toHaveCount(0);

      fixture.settle("answered");
      await fixture.live.notice();
      await expect(turn.getByText(liveAnswer.answer.text)).toBeVisible();
      await expect(turn.getByRole("link", { name: "Example Dental" })).toBeVisible();
      await expect(turn.getByText(partialText, { exact: true })).toHaveCount(0);
    });
  }
}

for (const state of ["queued", "working", "finished first"]) {
  test(`Doc Stop settles a question ${state}`, async (t) => {
    const fixture = await liveDocFixture(t, { state: state === "queued" ? "queued" : "working" });
    const { page } = fixture;
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible({ timeout: 2500 });
    const size = await stop.boundingBox();
    assert.ok(size && size.width === size.height && size.width >= 44);
    if (state === "finished first") fixture.raceStop();
    await stop.click();
    if (state === "working") {
      await expect.poll(() => fixture.cancellationRequested).toBe(true);
      await expect(stop).toBeEnabled();
      fixture.settle("cancelled");
      await fixture.live.notice();
    }
    const result = page.getByText(state === "finished first" ? liveAnswer.answer.text : "Stopped", { exact: true });
    await expect(result).toBeVisible({ timeout: 2500 });
    await expect(stop).toHaveCount(0);
    await page.getByRole("textbox", { name: "Question for Doc" }).fill("Check the lease.");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await page.reload();
    await expect(result).toBeVisible();
  });
}

for (const settlement of ["answered", "failed", "cancelled"] as const) {
  test(`One waiting Doc question can be edited, removed and promoted after ${settlement}`, async (t) => {
    const fixture = await liveDocFixture(t);
    const { page } = fixture;
    const box = page.getByRole("textbox", { name: "Question for Doc" });
    const send = page.getByRole("button", { name: "Send", exact: true });
    const waitingLine = page.getByText("Sends when Doc finishes", { exact: true });
    const edit = page.getByRole("button", { name: "Edit", exact: true });

    await box.fill("Check the east suite.");
    await expect(send).toBeEnabled({ timeout: 2500 });
    await send.click();
    await expect(waitingLine).toBeVisible();
    await box.fill("Check the west suite.");
    await expect(send).toBeDisabled();
    await edit.click();
    const waitingBox = page.getByRole("textbox", { name: "Waiting question" });
    await expect(waitingBox).toBeFocused();
    await waitingBox.fill("Check the north suite.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Check the north suite.", { exact: true })).toBeVisible();
    await expect(edit).toBeFocused();
    await expect(box).toHaveValue("Check the west suite.");
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByText("Check the north suite.", { exact: true })).toHaveCount(0);
    await expect(send).toBeEnabled();

    await send.click();
    await expect(waitingLine).toBeVisible();
    if (settlement === "answered") {
      await edit.click();
      await page.getByRole("textbox", { name: "Waiting question" }).fill("This edit is too late.");
      fixture.raceEdit();
      await page.getByRole("button", { name: "Save", exact: true }).click();
    } else {
      fixture.settle(settlement);
      await fixture.live.notice();
    }
    await expect(waitingLine).toHaveCount(0, { timeout: 2500 });
    await expect(edit).toHaveCount(0);
    await expect(page.getByText("Check the west suite.", { exact: true })).toBeVisible();
    await expect(page.getByText("This edit is too late.", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeEnabled();
  });
}

test("A Doc notice unlocks Send when a second tab removes the waiting question", async (t) => {
  const { page, url, live } = await liveDocFixture(t);
  const box = page.getByRole("textbox", { name: "Question for Doc" });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const waitingLine = page.getByText("Sends when Doc finishes", { exact: true });
  await expect(box).toBeEnabled();
  const otherTab = await page.context().newPage();
  await otherTab.goto(url);
  const otherBox = otherTab.getByRole("textbox", { name: "Question for Doc" });
  await otherBox.fill("Check the roof from the second tab.");
  await box.fill("Check the balcony.");
  await expect(send).toBeEnabled({ timeout: 2500 });
  await send.click();
  await expect(waitingLine).toBeVisible();

  const otherSend = otherTab.getByRole("button", { name: "Send", exact: true });
  await otherSend.click();
  await expect(otherTab.getByText("Sends when Doc finishes", { exact: true })).toBeVisible();
  await expect(otherSend).toBeDisabled();
  await expect(otherBox).toHaveValue("Check the roof from the second tab.");
  await otherTab.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(otherTab.getByText("Check the balcony.", { exact: true })).toHaveCount(0);

  await box.fill("Check the roof.");
  await expect(send).toBeDisabled();
  await live.notice();
  await expect(waitingLine).toHaveCount(0, { timeout: 2500 });
  await expect(send).toBeEnabled();
  await expect(box).toHaveValue("Check the roof.");
  await expect(page).toHaveURL(url);
});

for (const width of [390, 1440]) {
  for (const theme of ["light", "dark"]) {
    test(`Doc files Deal and Lead chat documents at ${width}px in ${theme}`, async (t) => {
      const recordId = "00000000-0000-4000-8000-000000000051";
      const dealDocument = "00000000-0000-4000-8000-000000000052";
      const earlier = "00000000-0000-4000-8000-000000000053";
      const newer = "00000000-0000-4000-8000-000000000054";
      const leadDocument = "00000000-0000-4000-8000-000000000055";
      const name = "Example terms.pdf";
      const question = "Read the example terms.";
      let context = { kind: "deal", id: recordId, skill: "compare_lois" };
      let turns = [{ ...answeredTurn, context, idempotency_key: id }];
      let saves = true;
      let extraction: string | null = earlier;
      let loseReceipt = false;
      const uploads = new Map<string, ArrayBuffer>();
      const filed = new Map<string, object>();
      const keys: string[] = [];
      const asks: unknown[] = [];
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          const url = new URL(request.url);
          const path = url.pathname;
          const record = `/api/engine/${context.kind}s/${recordId}`;
          const documentId = context.kind === "deal" ? dealDocument : leadDocument;
          if (path === "/api/engine/doc/conversations")
            return Response.json({ conversations: [conversation], next_before: null });
          if (path === detailPath) return Response.json({ conversation, turns });
          if (path === `/api/engine/doc/skill-sessions/lead/${recordId}/lead_outreach`)
            return Response.json({
              skill: "lead_outreach",
              title: "Reach out for Example Lead",
              record: { ref: { kind: "lead", id: recordId }, label: "Example Lead", href: `/leads?lead=${recordId}` },
              conversation_id: id,
              state: "working",
              completed_at: null,
            });
          if (path === "/api/engine/doc/turns" && request.method === "POST") {
            const ask = await request.json();
            assert.equal(ask.conversation_id, id);
            assert.equal(ask.question, question);
            asks.push(ask.context ?? null);
            const turn = {
              ...answeredTurn,
              id: `00000000-0000-4000-8000-${String(60 + asks.length).padStart(12, "0")}`,
              position: turns.length + 1,
              question,
              idempotency_key: ask.idempotency_key,
              context: ask.context ?? context,
            };
            turns.push(turn);
            return Response.json({ conversation_id: id, turn });
          }
          if (path.startsWith("/api/engine/files/") && request.method === "PUT") {
            if (!saves) return Response.json({ error: "not_found" }, { status: 404 });
            assert.equal(url.search, "");
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            const bytes = await request.arrayBuffer();
            const hash = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
            assert.equal(path, `/api/engine/files/${hash}`);
            uploads.set(hash, bytes);
            return Response.json({ sha256: hash }, { status: 201 });
          }
          if (path === `${record}/documents` && request.method === "POST") {
            const body = await request.json();
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            assert.ok(uploads.has(body.sha256));
            assert.deepEqual(body, {
              idempotency_key: body.idempotency_key,
              sha256: body.sha256,
              name,
              kind: "other",
              conversation_id: id,
            });
            keys.push(body.idempotency_key);
            const existing = filed.get(path);
            if (!existing) filed.set(path, { document_id: documentId, [`${context.kind}_id`]: recordId, name });
            if (loseReceipt) {
              loseReceipt = false;
              return Response.json({ error: "database_unavailable" }, { status: 503 });
            }
            return Response.json(filed.get(path), { status: existing ? 200 : 201 });
          }
          if (path === record && request.method === "GET")
            return Response.json({
              documents: [...filed.entries()]
                .filter(([path]) => path === `${record}/documents`)
                .map(([, receipt]) => receipt),
            });
          if (path === `${record}/documents/${documentId}/text` && request.method === "GET") {
            const exact = url.searchParams.get("extraction_id");
            if (!exact) assert.equal(url.searchParams.get("include_extraction"), "true");
            const selected = exact ?? extraction;
            return Response.json({
              document_id: documentId,
              content_hash: [...uploads.keys()][0],
              extraction_id: selected,
              pages: selected === null ? [] : [selected === earlier ? "Earlier terms" : "Newer terms"],
            });
          }
          return Response.json({}, { status: 404 });
        },
        undefined,
        { viewport: { width, height: 844 } },
      );
      await page.addInitScript((theme) => {
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
      }, theme);
      const url = `${origin}/doc-chats?mode=live&chat=${id}`;
      const picker = page.getByLabel("Choose document");
      const composer = page.getByLabel("Question for Doc");
      const chip = page.getByRole("button", { name: `Open text for ${name}` });
      const remove = page.getByRole("button", { name: `Remove ${name}` });
      const send = page.getByRole("button", { name: "Send", exact: true });
      const file = { name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 synthetic") };
      const drop = () =>
        composer.evaluate((field, name) => {
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(new File(["%PDF-1.7 synthetic"], name, { type: "application/pdf" }));
          field.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
          field.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
        }, name);
      const ask = async () => {
        await composer.fill(question);
        await send.click();
        await expect(composer).toHaveValue("");
      };
      const readDocuments = () =>
        page.evaluate(async (path) => (await fetch(path)).json(), `/api/engine/${context.kind}s/${recordId}`);

      await page.goto(url);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveAttribute("placeholder", "Ask Doc or drop LOIs");
      await expect(page.getByRole("button", { name: "Attach files" })).toHaveCount(0);
      await picker.setInputFiles({ ...file, name: "Example.exe" });
      await expect(page.getByText("Choose a PDF, Word, Excel or PowerPoint file.")).toBeVisible();
      assert.equal(uploads.size, 0);
      saves = false;
      await drop();
      await expect(page.getByText("Document saves are off for this record.")).toBeVisible();
      await expect(remove).toHaveCount(0);
      saves = true;
      loseReceipt = true;
      await drop();
      await page.getByRole("button", { name: "Retry document upload" }).click();
      await expect(chip).toBeVisible();
      assert.equal(keys.length, 2);
      assert.equal(keys[0], keys[1]);
      assert.equal(filed.size, 1);
      extraction = newer;
      saves = false;
      await chip.click();
      await expect(page.getByRole("dialog", { name })).toContainText("Earlier terms");
      await page.getByRole("button", { name: "Close document text" }).click();
      saves = true;
      await ask();
      assert.deepEqual(asks, [
        { ...context, documents: [{ document_id: dealDocument, extraction_id: earlier, name }] },
      ]);
      await expect(remove).toHaveCount(0);

      context = { kind: "lead", id: recordId, skill: "lead_outreach" };
      turns = [{ ...answeredTurn, context, idempotency_key: id }];
      extraction = null;
      await page.reload();
      await expect(composer).toBeEnabled();
      await drop();
      await expect(page.getByText("Filed in Documents. No extracted text is available.")).toBeVisible();
      await remove.click();
      await expect(remove).toHaveCount(0);
      assert.deepEqual(await readDocuments(), {
        documents: [{ document_id: leadDocument, lead_id: recordId, name }],
      });
      await ask();
      assert.equal(asks.at(-1), null);
      await picker.setInputFiles(file);
      await expect(chip).toBeVisible();
      await ask();
      assert.deepEqual(asks.at(-1), {
        ...context,
        documents: [{ document_id: leadDocument, extraction_id: null, name }],
      });
      extraction = earlier;
      await picker.setInputFiles(file);
      await expect(chip).toBeVisible();
      await ask();
      assert.deepEqual(asks.at(-1), {
        ...context,
        documents: [{ document_id: leadDocument, extraction_id: earlier, name }],
      });
      assert.equal(filed.size, 2);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });
  }
}

test("Doc action links open the exact turn, waiting question, or child job", async (t) => {
  const waiting = {
    ...queuedTurn,
    id: "00000000-0000-4000-8000-000000000081",
    position: 3,
    state: "waiting",
    question: "Check the example tour",
  };
  const childQuestion = { id: "00000000-0000-4000-8000-000000000082", text: "Which example market?" };
  const child = {
    id: "00000000-0000-4000-8000-000000000083",
    conversation_id: id,
    parent_turn_id: answered.id,
    lead_id: "00000000-0000-4000-8000-000000000084",
    queue_position: 2,
    prompt: "Review the example lead",
    state: "needs_answer",
    retry_of: null,
    question: childQuestion,
    result: null,
  };
  const otherChild = {
    ...child,
    id: "00000000-0000-4000-8000-000000000086",
    queue_position: 1,
    state: "ready",
    question: null,
    result: { text: "The other lead is ready.", href: "/leads" },
  };
  const latestAnswer = {
    ...answered,
    id: "00000000-0000-4000-8000-000000000085",
    position: 2,
    question: "Summarize the example tours",
    answer: { ...answered.answer, text: "Example tour details. ".repeat(200) },
  };
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations")
        return Response.json({ conversations: [conversation], next_before: null });
      if (path === detailPath)
        return Response.json({
          conversation,
          turns: [answered, latestAnswer, waiting],
          child_jobs: [otherChild, child],
        });
      if (path === "/api/engine/doc/link") return Response.json({ status: "mac_off" });
      if (path === "/api/engine/doc/shares") return Response.json({ shares: [] });
      return new Response(null, { status: 404 });
    },
    undefined,
    { viewport: { width: 1440, height: 900 } },
  );
  const chat = `${origin}/doc-chats?mode=live&chat=${id}`;
  const link = `${chat}&turn=${answered.id}`;
  const conversationRegion = page.getByRole("region", { name: "Conversation" });

  await t.test("an earlier turn scrolls into view", async () => {
    const turn = conversationRegion.getByText(answered.question, { exact: true });
    await page.goto(chat);
    await expect(turn).toBeAttached();
    await expect(turn).not.toBeInViewport();
    await page.goto(link);
    await expect(turn).toBeInViewport({ timeout: 2000 });
  });

  await t.test("a waiting question takes focus over the parent turn", async () => {
    await page.goto(`${link}&question=${waiting.id}`);
    const question = conversationRegion.getByRole("listitem").filter({ hasText: waiting.question });
    await expect(question).toBeFocused({ timeout: 2000 });
  });

  await t.test("the child job opens and its answer input takes focus on open and reload", async () => {
    await page.goto(`${link}&child_job=${child.id}&question=${childQuestion.id}`);
    const job = page.getByRole("region", { name: "Job #2" });
    const answer = job.getByRole("textbox", { name: "Answer for Doc" });
    await expect(job.getByText(childQuestion.text)).toBeVisible({ timeout: 2000 });
    await expect(answer).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(answer).toBeFocused();
    await expect(answer).toBeInViewport();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("link", { name: "New chat" }).click();
    await expect(page).toHaveURL(`${origin}/doc-chats?mode=live`);
  });
});

test("Lead jobs share one Doc chat with independent answers, retry, and cancel", async (t) => {
  const guid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const leads = Array.from({ length: 5 }, (_, i) => ({
    ref: { kind: "lead", id: guid(20 + i) },
    label: i < 2 ? "Example Dental" : `Example Lead ${i + 1}`,
    city: i === 0 ? "Example North" : "Example South",
  }));
  const enqueue = `${detailPath}/turns/${answeredTurn.id}/child-jobs`;
  const child = (job: string) => `/api/engine/doc/child-jobs/${job}`;
  const states = ["needs_answer", "ready", "working", "working", "queued"];
  const answer = { id: guid(40), text: "Which example market?" };
  const makeJob = ({ ref }: (typeof leads)[number], i: number, retry_of: string | null = null) => ({
    id: guid(30 + i),
    conversation_id: id,
    parent_turn_id: answeredTurn.id,
    lead_id: ref.id,
    queue_position: i + 1,
    prompt: "Review this lead",
    state: states[i],
    retry_of,
    question: i === 0 ? answer : null,
    result: i === 1 ? { text: "The southern example result.", href: child(guid(31)) } : null,
  });
  const jobs = leads.map((lead, i) => makeJob(lead, i));
  let enqueued = false;
  let held = true;
  let ordinary = false;
  let retryLost = true;
  const retries: unknown[] = [];
  const { page, origin } = await docChatFixture(t, async (request) => {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === "/api/engine/doc/shares") return Response.json({ shares: [] });
    if (path === "/api/engine/home/today")
      return Response.json({
        ok: true,
        schema_version: "home-today.v1",
        today: "2026-01-01",
        viewer: "joe",
        meetings: { state: "empty", items: [] },
      });
    if (path === detailPath)
      return Response.json({
        conversation,
        child_jobs: enqueued ? jobs : [],
        turns: ordinary
          ? [answered, { ...queuedTurn, id: guid(45), position: 2, question: "Check ordinary chat" }]
          : [answered],
      });
    if (path === "/api/engine/doc/link") return Response.json({ status: "mac_off" });
    if (path === "/api/engine/doc/records") return Response.json({ records: leads });
    if (path === "/api/engine/doc/turns") {
      assert.equal((await request.json()).question, "Check ordinary chat");
      ordinary = true;
      return Response.json(
        {
          conversation_id: id,
          turn: { ...queuedTurn, id: guid(45), position: 2, question: "Check ordinary chat" },
        },
        { status: 202 },
      );
    }
    if (path === enqueue) {
      const batch = (await request.json()).jobs;
      assert.deepEqual(
        batch.map(({ lead_id, prompt }: { lead_id: string; prompt: string }) => ({ lead_id, prompt })),
        leads.map(({ ref }) => ({ lead_id: ref.id, prompt: "Review this lead" })),
      );
      assert.equal(new Set(batch.map(({ idempotency_key }: { idempotency_key: string }) => idempotency_key)).size, 5);
      if (held) {
        held = false;
        return Response.json({ error: "version_conflict", reason: "held_by_partner" }, { status: 409 });
      }
      enqueued = true;
      return Response.json({ child_jobs: jobs }, { status: 202 });
    }
    const [jobId, action] = path.split("/").slice(5);
    const job = jobs.find(({ id }) => id === jobId);
    if (job && !action) return Response.json(job);
    if (job && action === "answer") {
      assert.equal(job.id, guid(30));
      assert.deepEqual(await request.json(), { question_id: answer.id, answer: "North" });
      job.state = "queued";
      job.question = null;
      return Response.json(job, { status: 202 });
    }
    if (job && action === "retry") {
      assert.equal(job.id, guid(32));
      retries.push(await request.json());
      if (retryLost) {
        retryLost = false;
        jobs.push({ ...job, id: guid(35), state: "queued", queue_position: 6, retry_of: job.id });
        return new Response(null, { status: 503 });
      }
      return Response.json(jobs.at(-1), { status: 202 });
    }
    if (job && action === "cancel") {
      assert.equal(job.id, guid(34));
      assert.deepEqual(await request.json(), {});
      job.state = "cancelled";
      return Response.json(job);
    }
    return Response.json({}, { status: 404 });
  });
  const errors: string[] = [];
  await page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ contentType: "text/css", body: "" }));
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.status() === 404) errors.push(response.url());
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (message.location().url === `${origin}${child(guid(32))}/retry` && message.text().includes("503")) return;
    if (message.location().url === `${origin}${enqueue}` && message.text().includes("409")) return;
    errors.push(message.text());
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({
        theme: new URLSearchParams(location.search).get("fixtureTheme") ?? "light",
        walkthroughSeen: { joe: true },
      }),
    );
  });
  page.setDefaultTimeout(4000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await page.getByRole("button", { name: "Add lead jobs" }).click();
  const title = page.locator("#docContext .doc-chat__context-title");
  const heading = page.locator("#docLeadJobs .doc-chat__jobs-head h2");
  await expect(title).toHaveText("Context", { timeout: 2000 });
  const context = page.getByRole("button", { name: "Context", exact: true });
  await expect(context).toHaveAttribute("aria-expanded", "true");
  await expect(context).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  assert.match(await context.evaluate((node) => getComputedStyle(node).boxShadow), /inset/);
  await expect(heading).toHaveText("Lead jobs");
  await expect(heading).toBeVisible();
  const queue = page.getByRole("region", { name: "Lead jobs" });
  await queue.getByLabel("Instructions for each lead").fill("Review this lead");
  for (const [i, { label, city }] of leads.entries()) {
    await queue.getByRole("button", { name: "Pick a lead" }).click();
    await page.getByRole("searchbox", { name: "Find a lead" }).fill("Example");
    const button = page
      .getByRole("list", { name: "Matching records" })
      .getByRole("button", { name: new RegExp(`${label}.*${city}`) });
    await button.click();
    if (i === 4) await expect(queue.getByRole("button", { name: "Pick a lead" })).toBeDisabled();
  }
  await queue.getByRole("button", { name: "Queue lead jobs" }).click();
  await expect(queue.getByRole("alert")).toHaveText(
    "Another partner is working one of these leads. Remove it and queue the rest.",
  );
  await queue.getByRole("button", { name: "Queue lead jobs" }).click();
  const rows = queue.getByRole("list", { name: "Job queue" }).getByRole("listitem");
  await expect(rows).toHaveCount(5);
  const warning = rows.nth(0).locator(".doc-chat__job-state");
  assert.match(await warning.evaluate((node) => getComputedStyle(node, "::before").maskImage), /data:image/);
  const waiting = queue.locator(".doc-chat__jobs-waiting");
  await expect(waiting).toHaveText("1 needs an answer");
  assert.match(await waiting.evaluate((node) => getComputedStyle(node, "::before").maskImage), /data:image/);
  await page.setViewportSize({ width: 390, height: 844 });
  await queue.getByRole("button", { name: "Hide", exact: true }).click();
  await expect(waiting).toBeVisible();
  const ink = await waiting.evaluate((node) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--warn-ink)";
    node.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  await expect(waiting).toHaveCSS("color", ink);
  const show = queue.getByRole("button", { name: "Show", exact: true });
  const toggle = await show.evaluate((node) => {
    const body = node.closest(".v2-pane-body");
    const label = node.firstChild;
    if (!body || !(label instanceof Text)) throw Error("Missing the pane body or toggle label");
    const text = document.createRange();
    text.selectNodeContents(label);
    const contentRight = body.getBoundingClientRect().right - parseFloat(getComputedStyle(body).paddingRight);
    const { width, height } = node.getBoundingClientRect();
    return { delta: text.getBoundingClientRect().right - contentRight, width, height };
  });
  assert.ok(Math.abs(toggle.delta) <= 0.5 && toggle.width >= 44 && toggle.height >= 44, JSON.stringify(toggle));
  await show.click();
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [index, status] of ["Needs answer", "Ready", "Working", "Working", "Queued"].entries()) {
    await expect(rows.nth(index)).toContainText(status);
    await expect(rows.nth(index).getByRole("link", { name: "Open lead" })).toHaveAttribute(
      "href",
      `/leads?lead=${leads[index]?.ref.id}`,
    );
  }
  await expect(rows.nth(0).locator(".doc-chat__job-actions > *")).toHaveText(["Answer", "Open lead", "Cancel"]);
  for (const index of [0, 2]) {
    const tops = await rows
      .nth(index)
      .locator(".doc-chat__job-actions > *")
      .evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().top)));
    assert.equal(new Set(tops).size, 1, `Job ${index + 1}'s actions share one row: ${tops.join(", ")}`);
  }
  await expect(rows.nth(1).locator(".doc-chat__job-actions > *").first()).toHaveText("View result");
  await page.mouse.move(0, 0);
  const fg2 = await queue.evaluate((node) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--fg-2)";
    node.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  for (let index = 0; index < 5; index += 1) {
    await expect(rows.nth(index)).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(rows.nth(index)).toHaveCSS("border-top-width", "0px");
    await expect(rows.nth(index).getByRole("link", { name: "Open lead" })).toHaveCSS("color", fg2);
  }
  const headOrder = await queue.evaluate((node) => {
    const heading = node.querySelector(".doc-chat__jobs-head h2");
    const count = node.querySelector(".doc-chat__jobs-count");
    if (!heading || !count) throw Error("Missing jobs heading or count");
    return { headingBottom: heading.getBoundingClientRect().bottom, countTop: count.getBoundingClientRect().top };
  });
  assert.ok(headOrder.countTop >= headOrder.headingBottom - 0.5, JSON.stringify(headOrder));
  for (const index of [0, 1]) {
    await expect(rows.nth(index).locator(".doc-chat__job-main")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
  for (const index of [0, 1, 2]) {
    const delta = await rows.nth(index).evaluate((row) => {
      const title = row.querySelector(":scope > p");
      const firstAction = row.querySelector(".doc-chat__job-actions > *");
      if (!title || !firstAction) throw Error("Missing the job title or first action");
      if (firstAction.classList.contains("doc-chat__job-main")) {
        return firstAction.getBoundingClientRect().left - title.getBoundingClientRect().left;
      }
      const label = firstAction.firstChild;
      if (!(label instanceof Text)) throw Error("Missing the first action label");
      const text = document.createRange();
      text.selectNodeContents(label);
      return text.getBoundingClientRect().left - title.getBoundingClientRect().left;
    });
    assert.ok(Math.abs(delta) <= 0.5, `Job ${index + 1}'s first action meets its title: ${delta}px`);
  }
  for (const index of [0, 2]) {
    const delta = await rows.nth(index).evaluate((row) => {
      const label = row.querySelector(".doc-chat__job-cancel")?.firstChild;
      if (!(label instanceof Text)) throw Error("Missing the Cancel label");
      const text = document.createRange();
      text.selectNodeContents(label);
      const contentRight = row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
      return text.getBoundingClientRect().right - contentRight;
    });
    assert.ok(Math.abs(delta) <= 0.5, `Job ${index + 1}'s Cancel label meets its card edge: ${delta}px`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await rows.nth(4).getByRole("button", { name: "View details" }).click();
  const queuedJob = queue.getByRole("region", { name: "Job #5" });
  await expect(queuedJob.getByText("Review this lead")).toBeInViewport();
  await queuedJob.getByRole("button", { name: "Close job" }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await rows.nth(1).getByRole("button", { name: "View result" }).click();
  await expect(queue.getByText("The southern example result.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Conversation" }).getByText(answeredTurn.answer.text)).toBeVisible();
  await rows.nth(0).getByRole("button", { name: "Answer", exact: true }).click();
  await expect(queue.getByText(answer.text)).toBeVisible();
  await queue.getByRole("textbox", { name: "Answer for Doc" }).fill("North");
  await queue.getByRole("button", { name: "Send answer" }).click();
  await expect(rows.nth(0)).toContainText("Queued");

  const expiring = jobs[2];
  assert.ok(expiring);
  expiring.state = "failed";
  await live.notice(answeredTurn.id);
  await expect(rows.nth(2)).toContainText("Failed", { timeout: 2500 });
  for (const [index, clip] of [
    [1, "circle"],
    [2, "polygon"],
  ] as const) {
    const state = rows.nth(index).locator(".doc-chat__job-state");
    assert.ok((await state.evaluate((node) => getComputedStyle(node, "::before").clipPath)).startsWith(clip));
  }
  await expect(rows.nth(3).locator(".doc-chat__job-state .app-shell-icon")).toBeVisible();

  const composer = page.getByRole("textbox", { name: "Question for Doc" });
  await composer.fill("Check ordinary chat");
  await composer.press("Meta+Enter");
  await expect(composer).toHaveValue("");
  await expect(composer).toBeFocused();
  await expect(page.getByText("Check ordinary chat", { exact: true })).toBeVisible();
  await rows.nth(2).getByRole("button", { name: "Retry" }).click();
  await expect(queue.getByRole("alert")).toContainText("Try again");
  await rows.nth(2).getByRole("button", { name: "Retry" }).click();
  await expect(rows).toHaveCount(6);
  assert.equal(retries.length, 2);
  assert.deepEqual(retries[0], retries[1]);
  await rows.nth(4).getByRole("button", { name: "Cancel" }).click();
  await expect(rows.nth(4)).toContainText("Cancelled");
  await expect(rows.nth(3)).toContainText("Working");
  await expect(page.getByText("Check ordinary chat", { exact: true })).toBeVisible();
  assert.equal(ordinary, true);

  const pane = page.locator(".doc-chat__context .v2-pane-body");
  for (const width of [1440, 1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      await page.goto(`${origin}/doc-chats?mode=live&job=${guid(31)}&fixtureTheme=${theme}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(queue.getByText("The southern example result.")).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Conversation" }).getByText(answeredTurn.answer.text),
      ).toBeVisible();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await pane.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
      if (width === 390) {
        const actions = await queue.locator("button:visible, a:visible").all();
        for (const action of actions) {
          const box = await action.boundingBox();
          assert.ok(box && box.height >= 44 && box.width >= 44, (await action.textContent()) ?? "lead job action");
        }
      }
    }
  }
  assert.deepEqual(errors, []);
});

test("Cmd+Enter sends and focuses an empty Doc composer", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const composer = page.getByRole("textbox", { name: "Question for Doc" });
  await composer.fill("A shortcut question");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await composer.press("Meta+Enter");
  await expect(composer).toHaveValue("", { timeout: 2000 });
  await expect(composer).toBeFocused();
  await expect(page.getByText("A shortcut question", { exact: true })).toBeVisible();
});

test("Cmd+Enter waits until Doc link readiness enables Send", async (t) => {
  let sentCount = 0;
  let linkRequested = () => {};
  const linkPending = new Promise<void>((resolve) => {
    linkRequested = resolve;
  });
  let releaseLink = () => {};
  const linkGate = new Promise<void>((resolve) => {
    releaseLink = resolve;
  });
  t.after(() => releaseLink());
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === `/api/engine/doc/conversations/${id}`) return Response.json({ conversation, turns: [] });
    if (path === "/api/engine/doc/link") {
      linkRequested();
      await linkGate;
      return Response.json({ status: "ready", backend: "claude" });
    }
    if (path === "/api/engine/doc/turns") {
      sentCount++;
      const { question: asked, idempotency_key } = await request.json();
      return Response.json({
        conversation_id: id,
        turn: { ...answeredTurn, id, question: asked, idempotency_key },
      });
    }
    return new Response(null, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const composer = page.getByRole("textbox", { name: "Question for Doc" });
  const send = page.getByRole("button", { name: "Send", exact: true });
  await composer.fill("A shortcut question");
  await linkPending;
  await expect(send).toBeDisabled();
  await composer.press("Meta+Enter");
  await expect(composer).toHaveValue("A shortcut question");
  assert.equal(sentCount, 0);

  releaseLink();
  await expect(send).toBeEnabled();
  await composer.press("Meta+Enter");
  await expect(composer).toHaveValue("", { timeout: 2000 });
  await expect(composer).toBeFocused();
  await expect(page.getByText("A shortcut question", { exact: true })).toBeVisible();
  assert.equal(sentCount, 1);
});

const areaSource = { label: "Example suite record", href: `/deals?deal=${id}` };
const tourSource = { label: "Example tour record", href: "/calendar?event=fixture-tour" };
const areaTable = {
  kind: "table",
  title: "Recorded suite areas",
  columns: ["Suite", "Area"],
  rows: [[{ text: "Suite A", source: areaSource }, { text: "2,400 sq ft" }]],
};
const areaChart = {
  kind: "chart",
  chart: "bar",
  title: "Area by suite",
  unit: "sqft",
  points: [{ label: "Suite A", value: 2400, sources: [areaSource] }],
};
const tourChart = {
  kind: "chart",
  chart: "line",
  title: "Tours by month",
  unit: null,
  points: [
    { label: "2026-10", value: 1, sources: [tourSource] },
    { label: "2026-11", value: 2, sources: [tourSource, areaSource] },
  ],
};
const visualDiagrams = [
  {
    title: "Approval steps",
    mermaid:
      'flowchart TD\n%% review\nsubgraph Work[Work plan]\n direction LR\nA("Compare terms") -->|Ready| B[[Review lease]];\nend\nWork -.-> C{Sign lease}',
    labels: ["Work plan", "Compare terms", "Ready", "Review lease", "Sign lease"],
  },
  {
    title: "Suite choice",
    mermaid: "flowchart LR\nA[Compare suites] --> B[Choose suite] ==> C[Schedule tour]",
    labels: ["Compare suites", "Choose suite", "Schedule tour"],
  },
  {
    title: "Recorded sequence",
    mermaid: "timeline\ntitle Lease work\nsection First steps\n2026 : Review lease : Request draft\n  : Plan tour",
    labels: ["Lease work", "First steps", "2026", "Review lease", "Request draft", "Plan tour"],
  },
].map((diagram) => ({ kind: "diagram", ...diagram, sources: [tourSource] }));
const wrappedDiagram = {
  kind: "diagram",
  title: "Lease package flow",
  mermaid:
    "flowchart TD\nA[Review lease package] -->|Close when document review confirms all required lease terms and dates| B[Send the lease package]",
  sources: [tourSource],
};
const blockedDiagram = {
  kind: "diagram",
  title: "Blocked content",
  mermaid: 'flowchart TD\nA[Review lease]\nclick A "/calendar"',
  sources: [tourSource],
};
const brokenDiagram = {
  kind: "diagram",
  title: "Incomplete flow",
  mermaid: "flowchart TD\nA[Review lease] -->",
  sources: [tourSource],
};
const cyclicDiagrams = ["TD", "LR"].map((direction) => ({
  kind: "diagram",
  title: `Cyclic lease review (${direction})`,
  mermaid: `flowchart ${direction}
A[Step A] --> B[Step B] --> C[Step C] --> D[Step D] --> E[Step E]
A -->|Alpha review needs the example lease before sending| E
B -->|Bravo review needs the example lease before sending| D
E --> A`,
  sources: [tourSource],
}));

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  for (const theme of ["light", "dark"]) {
    test(`Doc shows sourced visuals and restores them from history at ${viewport.width}px in ${theme}`, async (t) => {
      const hasTouch = viewport.width === 390;
      const turn = {
        ...answeredTurn,
        idempotency_key: id,
        answer: { ...answeredTurn.answer, visuals: [areaTable, areaChart, tourChart] },
      };
      const savedTurns = [
        turn,
        {
          ...turn,
          id: "00000000-0000-4000-8000-000000000003",
          position: 2,
          answer: {
            ...answeredTurn.answer,
            text: "Here are the recorded steps.",
            visuals: visualDiagrams.map(({ labels, ...diagram }) => diagram),
          },
        },
        {
          ...turn,
          id: "00000000-0000-4000-8000-000000000004",
          position: 3,
          answer: {
            ...answeredTurn.answer,
            text: "The source record is still available.",
            visuals: [blockedDiagram, brokenDiagram, wrappedDiagram],
          },
        },
        {
          ...turn,
          id: "00000000-0000-4000-8000-000000000005",
          position: 4,
          answer: { ...answeredTurn.answer, text: "Here are the review cycles.", visuals: cyclicDiagrams },
        },
      ];
      let hasAsked = false;
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          switch (new URL(request.url).pathname) {
            case "/api/engine/doc/turns":
              hasAsked = true;
              return Response.json({
                conversation_id: id,
                turn: { ...turn, idempotency_key: (await request.json()).idempotency_key },
              });
            case "/api/engine/doc/conversations":
              return Response.json({ conversations: hasAsked ? [conversation] : [], next_before: null });
            case detailPath:
              return Response.json({ conversation, turns: savedTurns });
            default:
              return new Response(null, { status: 404 });
          }
        },
        undefined,
        { viewport, hasTouch },
      );
      const pageErrors: Error[] = [];
      page.on("pageerror", (error) => pageErrors.push(error));
      const violations: string[] = [];
      await page.exposeFunction("recordDiagramCspViolation", (directive: string) => violations.push(directive));
      await page.addInitScript((theme) => {
        document.addEventListener("securitypolicyviolation", (event) => {
          Reflect.get(window, "recordDiagramCspViolation")(event.effectiveDirective);
        });
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
      }, theme);

      const verifyCharts = async (reopened: boolean) => {
        const answer = page.getByText(turn.answer.text, { exact: true });
        await expect(answer).toBeVisible();
        const visuals = page.locator("#main").getByRole("heading", { level: 2 });
        await expect(visuals).toHaveText([
          areaTable.title,
          areaChart.title,
          tourChart.title,
          ...(reopened
            ? [
                ...visualDiagrams.map(({ title }) => title),
                blockedDiagram.title,
                brokenDiagram.title,
                wrappedDiagram.title,
                ...cyclicDiagrams.map(({ title }) => title),
              ]
            : []),
        ]);
        const table = page.getByRole("region", { name: areaTable.title });
        const suite = table.getByRole("link", { name: "Suite A" });
        await expect(suite).toHaveAttribute("href", areaSource.href);
        await expect(suite).toHaveAttribute("title", areaSource.label);
        await expect(table.getByRole("cell", { name: "2,400 sq ft" }).getByRole("link")).toHaveCount(0);

        for (const [chart, label, value, citation] of [
          [areaChart, "Suite A", "2,400 sq ft", areaSource],
          [tourChart, "2026-11", "2", tourSource],
        ] as const) {
          const region = page.getByRole("region", { name: chart.title });
          const mark = region.getByRole("button", { name: label, exact: true });
          const selection = region.getByRole("region", { name: "Selected point" });
          await expect(selection).toHaveCount(0);
          if (hasTouch) await mark.tap();
          else await mark.hover();
          await expect(selection).toContainText(`${label} ${value}`);
          await expect(selection.getByRole("link", { name: citation.label })).toHaveAttribute("href", citation.href);
          if (!hasTouch) await selection.getByRole("link", { name: citation.label }).hover();
          await expect(selection).toContainText(`${label} ${value}`);
        }
      };

      const navigation = await page.goto(`${origin}/doc-chats?mode=live`);
      assert.match(navigation?.headers()["content-security-policy"] ?? "", /style-src 'self'(?: |;|$)/);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.getByLabel("Question for Doc").fill(question);
      const send = page.getByRole("button", { name: "Send", exact: true });
      if (hasTouch) await send.tap();
      else await send.click();
      await verifyCharts(false);

      await page.goto(`${origin}/doc-chats?mode=live`);
      if (hasTouch) await page.getByRole("button", { name: "Recent chats", exact: true }).click();
      await page.getByRole("link", { name: question }).click();
      await verifyCharts(true);
      const line = page.getByRole("region", { name: tourChart.title });
      await line.getByRole("button", { name: "2026-10", exact: true }).press("Space");
      const selection = line.getByRole("region", { name: "Selected point" });
      await expect(selection).toContainText("2026-10 1");
      await expect(selection.getByRole("link")).toHaveAttribute("href", tourSource.href);
      await expect(page.getByText("Here are the recorded steps.", { exact: true })).toBeVisible();
      for (const diagram of visualDiagrams) {
        const region = page.getByRole("region", { name: diagram.title });
        const image = region.getByRole("img", { name: diagram.title });
        await expect(image).toBeVisible();
        for (const label of diagram.labels) await expect(image.getByText(label, { exact: true })).toBeVisible();
        await expect(image.getByText("Work", { exact: true })).toHaveCount(0);
        await expect(region.locator("pre")).toHaveText(diagram.mermaid, { useInnerText: true });
        await expect(region.getByRole("link", { name: tourSource.label })).toHaveAttribute("href", tourSource.href);
      }
      const wrapped = page.getByRole("img", { name: wrappedDiagram.title });
      await expect(wrapped.locator("tspan").filter({ hasText: /^Close when/ })).toBeVisible();
      for (const { title } of cyclicDiagrams) {
        const cycle = page.getByRole("img", { name: title });
        await expect(cycle.locator(".doc-chat__diagram-edge-label > rect")).toHaveCount(2);
      }
      const wide = page.getByRole("region", { name: "Suite choice diagram", exact: true });
      const scrolls = await wide.evaluate((element) => element.scrollWidth > element.clientWidth);
      assert.equal(scrolls, viewport.width === 390);
      for (const diagram of [blockedDiagram, brokenDiagram]) {
        const region = page.getByRole("region", { name: diagram.title });
        assert.equal(await region.locator("pre").textContent(), diagram.mermaid);
        await expect(region.getByRole("img")).toHaveCount(0);
        await expect(region.getByRole("link", { name: tourSource.label })).toHaveAttribute("href", tourSource.href);
      }
      await expect(page.getByText("The source record is still available.", { exact: true })).toBeVisible();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(violations.length, 0, [...new Set(violations)].join(", "));
      await expect(
        page.locator("svg.doc-chat__diagram[style], svg.doc-chat__diagram [style], svg.doc-chat__diagram style"),
      ).toHaveCount(0);
      assert.deepEqual(pageErrors, []);
      await page.route(`${origin}${tourSource.href}`, (route) => route.fulfill({ body: "Example tour" }));
      await selection.getByRole("link", { name: tourSource.label }).click();
      await expect(page).toHaveURL(`${origin}${tourSource.href}`);
    });
  }
}

test("reviewed lead jobs go to a campaign preview that names missing contacts separately", async (t) => {
  const guid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const sequence = guid(60);
  const jobs = [0, 1, 2].map((i) => ({
    id: guid(50 + i),
    conversation_id: id,
    parent_turn_id: answeredTurn.id,
    lead_id: guid(55 + i),
    queue_position: i + 1,
    prompt: "Research an opening",
    state: i === 2 ? "queued" : "ready",
    retry_of: null,
    question: null,
    result: i === 2 ? null : { text: `Opening ${i + 1}`, href: `/api/engine/doc/child-jobs/${guid(50 + i)}` },
  }));
  const message = { step_order: 1, delay_days: 0, subject: "Example subject", body: "Example note." };
  const requests: unknown[] = [];
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === "/api/engine/doc/shares") return Response.json({ shares: [] });
    if (path === "/api/engine/doc/link") return Response.json({ status: "mac_off" });
    if (path === detailPath) return Response.json({ conversation, child_jobs: jobs, turns: [] });
    if (path === "/api/engine/lead-management/sequences")
      return Response.json({
        sequences: [
          {
            id: sequence,
            slug: "example",
            name: "Example Sequence",
            play_category: "associate",
            vertical: null,
            description: "",
            active: true,
            updated_at: created_at,
            steps: [
              {
                id: guid(61),
                step_order: 1,
                delay_days: 0,
                subject_template: "Example subject",
                body_template: "Example note.",
                offer_label: "Example offer",
              },
            ],
          },
        ],
      });
    if (path === "/api/engine/lead-management/campaigns/enroll") {
      requests.push(await request.json());
      return Response.json({
        batch_id: guid(62),
        preview_fingerprint: "a".repeat(64),
        previews: [{ ...message, recipient_email: "first@example.test", email_status: "verified" }],
        excluded: [],
        missing_contact: [{ candidate_id: jobs[1]?.lead_id }],
      });
    }
    if (path === "/api/engine/lead-management/campaigns/approve-batch") {
      requests.push(await request.json());
      return Response.json({ approved: 1, sends_queued: 1 });
    }
    return Response.json({ ok: true });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const queue = page.getByRole("region", { name: "Lead jobs" });
  const rows = queue.getByRole("list", { name: "Job queue" }).getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(2).getByRole("checkbox", { name: "Reviewed" })).toHaveCount(0);
  await expect(queue.getByRole("region", { name: "Reviewed leads preview" })).toHaveCount(0);
  await rows.nth(0).getByRole("checkbox", { name: "Reviewed" }).check();
  await rows.nth(1).getByRole("checkbox", { name: "Reviewed" }).check();
  const preview = queue.getByRole("region", { name: "Reviewed leads preview" });
  await preview.getByRole("button", { name: "Preview 2 reviewed leads" }).click();
  await expect(preview.getByRole("status")).toHaveText("1 message to review");
  await expect(preview).toContainText("No email on file for job #2.");
  await expect(preview).not.toContainText("Not added");
  await preview.getByRole("button", { name: "Approve these messages" }).click();
  await expect(queue.getByRole("status")).toHaveText("1 enrolled · 1 sends scheduled");
  assert.deepEqual(requests, [
    { sequence_id: sequence, child_job_ids: [jobs[0]?.id, jobs[1]?.id], allow_mx_only: false },
    { batch_id: guid(62), preview_fingerprint: "a".repeat(64), allow_mx_only: false },
  ]);
});

test("Ask Doc avoids extra /auth/session checks on normal reads and sends while keeping 404 verification", async (t) => {
  let unavailable = false;
  const secondTurnId = "00000000-0000-4000-8000-000000000071";
  const secondTurn = {
    ...answered,
    id: secondTurnId,
    position: 2,
    question: "Any updates on North?",
    answer: { kind: "answer", text: "North is still active.", sources: [], proposal: null },
  };
  let turns = [answered];
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === "/api/engine/doc/shares") return Response.json({ shares: [] });
    if (path === "/api/engine/doc/link") return Response.json({ status: "ready" });
    if (path === detailPath) {
      if (unavailable) return Response.json({ error: "not_found" }, { status: 404 });
      return Response.json({ conversation, turns });
    }
    if (path === "/api/engine/doc/turns" && request.method === "POST") {
      const payload = Object(await request.json());
      const created = {
        ...secondTurn,
        idempotency_key: String(Reflect.get(payload, "idempotency_key")),
        question: String(Reflect.get(payload, "question")),
      };
      turns = [answered, created];
      return Response.json({ conversation_id: id, turn: created });
    }
    return Response.json({}, { status: 404 });
  });
  let sessionChecks = 0;
  await page.route("**/auth/session", (route) => {
    sessionChecks++;
    return route.continue();
  });
  const live = await docSocket(page);
  const initialShares = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/engine/doc/shares",
  );
  const initialLink = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/engine/doc/link");
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(answered.answer.text)).toBeVisible();
  await Promise.all([initialShares, initialLink]);
  assert.equal(sessionChecks, 0, "opening Ask Doc makes no extra browser /auth/session round trips");

  const composer = page.getByLabel("Question for Doc");
  await composer.fill("Any updates on North?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("North is still active.")).toBeVisible();
  assert.equal(sessionChecks, 0, "sending a question makes no extra /auth/session round trips");

  unavailable = true;
  await live.notice(secondTurnId);
  await expect(page.locator("#main").getByRole("status")).toHaveText("Conversation unavailable");
  assert.equal(sessionChecks, 1, "a 404 conversation lookup still verifies /auth/session fresh");
});

test("Typing in Ask Doc and ticking the working timer do not re-render settled turns", async (t) => {
  const settledTurn = {
    ...answered,
    answer: {
      kind: "answer",
      text: "Summary:\n\n| Deal | Stage |\n| --- | --- |\n| North | Active |",
      sources: [],
      proposal: null,
    },
  };
  const workingTurn = {
    ...queuedTurn,
    id: "00000000-0000-4000-8000-000000000072",
    position: 2,
    question: "What changed this week?",
    state: "working",
  };
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === "/api/engine/doc/shares")
      return Response.json({ shares: [{ share_id: "00000000-0000-4000-8000-000000000073", created_at }] });
    if (path === "/api/engine/doc/link") return Response.json({ status: "ready" });
    if (path === detailPath) return Response.json({ conversation, turns: [settledTurn, workingTurn] });
    return Response.json({}, { status: 404 });
  });
  await pausedClock(page, new Date(created_at));
  await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByRole("cell", { name: "North" })).toBeVisible();
  await expect(page.getByText("Doc is working · 0s")).toBeVisible();
  await expect(page.locator("#docSharedChats")).toBeAttached();
  await expect(page.locator('.doc-chat__mac[data-ready="true"]')).toBeAttached();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

  const readProbe = () =>
    page.evaluate(() => {
      const probe = Reflect.get(window, "__docRenderProbe");
      if (typeof probe !== "object" || probe === null) throw new Error("Missing render probe");
      const read = Reflect.get(probe, "read");
      if (typeof read !== "function") throw new Error("Missing probe.read");
      const result = Object(read.call(probe));
      return {
        tableRefWrites: Number(Reflect.get(result, "tableRefWrites")),
        settledPropsChanged: Boolean(Reflect.get(result, "settledPropsChanged")),
        listPropsChanged: Boolean(Reflect.get(result, "listPropsChanged")),
      };
    });

  await page.evaluate(() => {
    const list = document.querySelector("ol.doc-chat__turns");
    const settledItem = list?.querySelector("li");
    const tableScroll = settledItem?.querySelector(".doc-chat__table-scroll");
    if (!list || !settledItem || !(tableScroll instanceof HTMLElement)) {
      throw new Error("Expected rendered turn list and settled table");
    }
    const fiberPropsSet = (node: Element) => {
      const key = Object.keys(node).find((name) => name.startsWith("__reactFiber$"));
      const fiber = key ? Reflect.get(node, key) : undefined;
      const seen = new Set<unknown>();
      if (typeof fiber === "object" && fiber !== null) {
        seen.add(Reflect.get(fiber, "memoizedProps"));
        const alternate = Reflect.get(fiber, "alternate");
        if (typeof alternate === "object" && alternate !== null) seen.add(Reflect.get(alternate, "memoizedProps"));
      }
      return seen;
    };
    const hasNewProps = (node: Element, known: Set<unknown>) => {
      for (const props of fiberPropsSet(node)) {
        if (!known.has(props)) return true;
      }
      return false;
    };
    let tableRefWrites = 0;
    const protoDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "tabIndex");
    Object.defineProperty(tableScroll, "tabIndex", {
      configurable: true,
      get() {
        return protoDescriptor?.get?.call(this) ?? 0;
      },
      set(value: number) {
        tableRefWrites++;
        protoDescriptor?.set?.call(this, value);
      },
    });
    const probe = {
      initialSettledProps: fiberPropsSet(settledItem),
      listPropsSnapshot: fiberPropsSet(list),
      read() {
        return {
          tableRefWrites,
          settledPropsChanged: hasNewProps(settledItem, this.initialSettledProps),
          listPropsChanged: hasNewProps(list, this.listPropsSnapshot),
        };
      },
      snapshotList() {
        this.listPropsSnapshot = fiberPropsSet(list);
      },
    };
    Reflect.set(window, "__docRenderProbe", probe);
  });

  await page.clock.runFor(5_000);
  await expect(page.getByText("Doc is working · 5s")).toBeVisible();
  assert.deepEqual(
    await readProbe(),
    { tableRefWrites: 0, settledPropsChanged: false, listPropsChanged: false },
    "working clock ticks do not re-render settled turns or the turn list",
  );

  const composer = page.getByLabel("Question for Doc");
  await composer.click();
  await composer.pressSequentially("A");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const probe = Reflect.get(window, "__docRenderProbe");
    if (typeof probe === "object" && probe !== null) {
      const snapshotList = Reflect.get(probe, "snapshotList");
      if (typeof snapshotList === "function") snapshotList.call(probe);
    }
  });
  await composer.pressSequentially(" follow-up note");
  assert.deepEqual(
    await readProbe(),
    { tableRefWrites: 0, settledPropsChanged: false, listPropsChanged: false },
    "typing in the composer does not re-render settled turns or parent turn list on subsequent keystrokes",
  );

  await composer.fill("");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  const afterClear = await readProbe();
  assert.equal(afterClear.tableRefWrites, 0, "clearing the composer does not re-render settled turns");
  assert.equal(afterClear.settledPropsChanged, false, "settled turn fiber props stay unchanged after clear");
});
