import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page, Request, Route } from "playwright";
import { quietLiveSocket } from "./browser-harness.ts";
import {
  dashboard,
  dashboardOf,
  draftCard,
  id,
  mailSource,
  useHomeSectionsArtifact as prepareHome,
  refreshOnReturn,
  step,
} from "./home-sections-fixture.ts";

prepareHome();
const rewrites = "/api/engine/doc/email-rewrites";
const isRewrite = (request: Request) => request.method() === "POST" && new URL(request.url()).pathname === rewrites;
const original = { subject: "  Re: Scope ", body: "  Unsaved text.\n\nThank you.  " };
const answer = { state: "answered", subject: "Scope", body: "Revised." } as const;

async function start(t: TestContext, width = 1440, height = 900, theme: "light" | "dark" = "light") {
  const fixture = await dashboard(t, width, theme);
  const page: Page = fixture.page;
  await quietLiveSocket(page);
  await page.setViewportSize({ width, height });
  const draft = draftCard();
  const second = step(7, "Check another card");
  fixture.state.items = [draft, second];
  const requests: Record<string, unknown>[] = [];
  const submissions: string[] = [];
  page.on("request", (r) => {
    if (
      r.url().endsWith("/submission") ||
      r.postData()?.includes("submit-engine-home-draft") ||
      (r.method() === "POST" && /\/doc\/(home-notes|conversations)/.test(r.url()))
    )
      submissions.push(r.url());
  });
  await page.route(`**${rewrites}`, (route) => {
    const data = route.request().postDataJSON();
    requests.push(data);
    return route.fulfill({ status: 202, json: { id: data.idempotency_key } });
  });
  await page.route(`**${rewrites}/*`, (route) => route.fulfill({ json: answer }));
  await fixture.open("/?mode=live");
  const card = page.getByRole("button", { name: draft.title });
  await card.click();
  const review = page.locator(".home-focus-host");
  await review.getByRole("button", { name: "Email", exact: true }).click();
  await review.getByRole("button", { name: "Edit", exact: true }).click();
  const subject = review.getByRole("textbox", { name: "Subject", exact: true });
  const body = review.getByRole("textbox", { name: "Message", exact: true });
  await subject.fill(original.subject);
  await body.fill(original.body);
  const instruction = review.getByRole("textbox", { name: "Email instructions" });
  await instruction.fill("Keep it short");
  const rewrite = review.getByRole("button", { name: "Rewrite", exact: true });
  const undo = review.getByRole("button", { name: "Undo", exact: true });
  async function holdRewrite(...later: PromiseWithResolvers<Route>[]) {
    const first = Promise.withResolvers<Route>();
    const polls = [first, ...later];
    await page.route(
      `**${rewrites}`,
      async (route) => {
        const { idempotency_key } = route.request().postDataJSON();
        await page.route(`${route.request().url()}/${idempotency_key}`, (poll) => polls.shift()?.resolve(poll), {
          times: polls.length,
        });
        await route.fallback();
      },
      { times: 1 },
    );
    const submitted = page.waitForRequest(isRewrite);
    await rewrite.click();
    await finished(await submitted);
    return first.promise;
  }
  return {
    page,
    holdRewrite,
    state: fixture.state,
    card,
    review,
    subject,
    body,
    instruction,
    rewrite,
    undo,
    requests,
    submissions,
    other: page.getByRole("button", { name: second.title }),
  };
}

async function finished(request: Request) {
  const response = await request.response();
  assert.ok(response);
  assert.ok(response.ok());
  assert.equal(await response.finished(), null);
}

async function progress(route: Route, json: { state: "queued" | "working" | "failed" } | typeof answer) {
  await route.fulfill({ json });
  await finished(route.request());
}

async function lateAnswer(route: Route, body: string = answer.body) {
  await route.fulfill({ json: { ...answer, body } });
  assert.equal(await route.request().response(), null);
  assert.equal(route.request().failure()?.errorText, "net::ERR_ABORTED");
}

test("Enter adds a line and Rewrite previews unsaved text, Undo restores it exactly and only Save draft writes a revision", async (t) => {
  const { page, state, review, subject, body, instruction, rewrite, undo, requests, submissions } = await start(t);
  await instruction.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(requests.length, 0);
  await instruction.press("End");
  await instruction.press("Enter");
  await expect(instruction).toHaveValue("Keep it short\n");
  await instruction.press("ControlOrMeta+Z");
  await expect(instruction).toHaveValue("Keep it short");
  await instruction.blur();
  assert.equal(requests.length, 0);
  await rewrite.click();
  await expect(body).toHaveValue(answer.body);
  await expect(subject).toHaveValue(answer.subject);
  assert.deepEqual(requests[0], {
    ...original,
    instruction: "Keep it short",
    target: { kind: "reply", draft_id: state.draft.draft_id, version: 1 },
    idempotency_key: requests[0]?.idempotency_key,
  });
  assert.equal(state.draftWrites.length, 0);
  await undo.click();
  await expect(body).toHaveValue(original.body);
  await expect(subject).toHaveValue(original.subject);
  await expect(instruction).toHaveValue("");
  await review.getByRole("button", { name: "Edit instructions" }).click();
  await rewrite.click();
  await expect(body).toHaveValue(answer.body);
  await review.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Saved as a draft. Nothing was sent.", { exact: true })).toBeVisible();
  assert.equal(state.draftWrites.length, 1);
  assert.equal(state.draftWrites[0]?.version, 1);
  assert.partialDeepStrictEqual(state.draftWrites[0], { rewrite_id: requests[1]?.idempotency_key });
  assert.equal(state.draftWrites[0]?.body, answer.body);
  assert.equal(new Set([...requests.map((r) => r.idempotency_key), state.draftWrites[0]?.idempotency_key]).size, 3);
  await undo.click();
  await expect(body).toHaveValue(original.body);
  await expect(subject).toHaveValue(original.subject);
  assert.equal(state.draft.version, 2);
  assert.equal(state.draftWrites.length, 1);
  assert.deepEqual(submissions, []);
});

for (const change of ["typing", "switching"])
  test(`a late rewrite cannot replace text after ${change}`, async (t) => {
    const { body, card, other, holdRewrite, undo } = await start(t);
    const route = await holdRewrite();
    if (change === "typing") await body.fill("Keep my words.");
    else {
      await other.click();
      await card.click();
      await expect(body).toHaveValue(original.body);
    }
    await lateAnswer(route);
    await expect(body).toHaveValue(change === "typing" ? "Keep my words." : original.body);
    await expect(undo).toHaveCount(0);
  });

for (const status of [409, 503])
  test(`rewrite refusal ${status} preserves wording and instruction`, async (t) => {
    const { page, body, subject, instruction, rewrite, review } = await start(t);
    await page.route(`**${rewrites}`, (route) => route.fulfill({ status, json: { error: "unavailable" } }));
    await rewrite.click();
    await expect(review.getByText(status === 409 ? /draft changed/i : /Mac is unavailable/i)).toBeVisible();
    await expect(body).toHaveValue(original.body);
    await expect(subject).toHaveValue(original.subject);
    await expect(instruction).toHaveValue("Keep it short");
  });

test("Home shows queue progress and retires Undo when the partner edits the preview", async (t) => {
  const { body, subject, review, holdRewrite, undo } = await start(t);
  const working = Promise.withResolvers<Route>();
  const completed = Promise.withResolvers<Route>();
  const queued = await holdRewrite(working, completed);
  await progress(queued, { state: "queued" });
  // The POST also shows "Waiting for Doc". The next poll proves the queued reply was consumed.
  const next = await working.promise;
  await expect(review.getByText("Waiting for Doc", { exact: true })).toBeVisible();
  await progress(next, { state: "working" });
  await expect(review.getByText("Rewriting", { exact: true })).toBeVisible();
  await progress(await completed.promise, answer);
  await expect(subject).toHaveValue(answer.subject);
  await expect(body).toHaveValue(answer.body);
  await expect(undo).toBeVisible();
  await body.fill("My edit");
  await expect(undo).toHaveCount(0);
});

test("a newer instruction wins even when the previous answer arrives last", async (t) => {
  const { body, instruction, rewrite, holdRewrite } = await start(t);
  const first = await holdRewrite();
  await instruction.fill("Shorter still");
  await rewrite.click();
  await expect(body).toHaveValue(answer.body);
  await lateAnswer(first, "Old answer");
  await expect(body).toHaveValue(answer.body);
});

test("a dropped rewrite response reuses the key until the instruction changes", async (t) => {
  const { page, instruction, rewrite, holdRewrite, review, requests, body } = await start(t);
  const unavailable = review.getByText(/Mac is unavailable/i);
  await page.route(
    `**${rewrites}`,
    (route) => {
      requests.push(route.request().postDataJSON());
      return route.abort("connectionreset");
    },
    { times: 2 },
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    const dropped = page.waitForEvent("requestfailed", isRewrite);
    await rewrite.click();
    await dropped;
    await expect(unavailable).toBeVisible();
  }
  const first = requests[0]?.idempotency_key;
  assert.match(String(first), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(requests[1]?.idempotency_key, first);
  await instruction.fill("Make it warmer");
  await progress(await holdRewrite(), { state: "failed" });
  await expect(review.getByText(/couldn’t rewrite/i)).toBeVisible();
  assert.notEqual(requests[2]?.idempotency_key, first);
  await rewrite.click();
  await expect(body).toHaveValue(answer.body);
  assert.notEqual(requests[3]?.idempotency_key, requests[2]?.idempotency_key);
});

test("a focus refresh to a newer draft discards a late rewrite and keeps unsaved text", async (t) => {
  const { page, state, subject, body, holdRewrite, review, undo } = await start(t);
  const route = await holdRewrite();
  state.draft = { ...state.draft, version: 2, body: "Saved elsewhere." };
  state.items = [{ ...draftCard(), source_version: "2", base_version: "2:0:inbox" }, step(7, "Refreshed card")];
  const refreshed = page.waitForRequest("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6");
  await refreshOnReturn(page);
  await finished(await refreshed);
  await expect(page.getByRole("button", { name: "Refreshed card" })).toBeVisible();
  await lateAnswer(route);
  await expect(review.getByText("Waiting for Doc")).toHaveCount(0);
  await expect(review.getByText("Saved elsewhere.", { exact: true })).toBeVisible();
  const unsaved = review.getByRole("region", { name: "Your unsaved edit" });
  await expect(unsaved).toBeVisible();
  await expect(review.getByRole("button", { name: "Save draft" })).toBeDisabled();
  await unsaved.getByRole("button", { name: "Use my edits" }).click();
  await expect(body).toHaveValue(original.body);
  await expect(subject).toHaveValue(original.subject);
  await expect(undo).toHaveCount(0);
});

for (const prior of [false, true])
  for (const started of [false, true])
    test(`changed writing context blocks approval until review (preview ${prior}, writing ${started})`, async (t) => {
      const { review, body, holdRewrite, instruction, rewrite, undo, requests, state } = await start(t);
      if (prior) {
        await rewrite.click();
        await expect(body).toHaveValue(answer.body);
        await instruction.fill("Keep it formal");
      }
      const next = Promise.withResolvers<Route>();
      let held = await holdRewrite(next);
      const save = review.getByRole("button", { name: "Save draft" });
      const send = review.getByRole("button", { name: "Send reply" });
      await expect(save).toBeDisabled();
      await expect(send).toBeDisabled();
      if (started) {
        await progress(held, { state: "working" });
        held = await next.promise;
      }
      await held.fulfill({ status: 409, json: { error: "draft_changed" } });
      await expect(review.getByText("Writing context changed. Review the draft again.")).toBeVisible();
      await expect(save).toBeDisabled();
      await expect(send).toBeDisabled();
      await expect(body).toHaveValue(prior ? answer.body : original.body);
      await review.getByRole("button", { name: "Review draft" }).click();
      await expect(send).toBeEnabled();
      assert.equal(state.draftWrites.length, 0);
      assert.equal(requests.length, prior ? 2 : 1);
      if (prior) await undo.click();
      await expect(body).toHaveValue(original.body);
    });

async function replyWithNotes(t: TestContext) {
  const { page, state, open } = await dashboard(t, 390, "light");
  const draft = draftCard();
  state.items = [draft];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
    }),
  );
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    route.fulfill({ json: { ...dashboardOf(state.items), doc_notes: { cleared: [], directions: [] } } }),
  );
  await open("/?mode=live");
  await page.getByRole("button", { name: draft.title }).click();
  const pane = page.locator(".home-focus-host");
  const button = (name: string) => pane.getByRole("button", { name, exact: true });
  await expect(button("Email")).toBeVisible();
  return { page, pane, button };
}

test("only Leave note recovers a refused note and can clear the reply", async (t) => {
  const { page, pane, button } = await replyWithNotes(t);
  await page.route("**/api/engine/doc/home-notes", (route) =>
    route.fulfill({ status: 409, json: { error: "version_conflict" } }),
  );
  const ask = pane.getByRole("textbox", { name: "Ask Doc", exact: true });
  const note = pane.getByRole("textbox", { name: "Leave note", exact: true });
  await button("Leave note").click();
  await note.fill("Check this tomorrow.");
  await button("Leave note & clear").click();
  await expect(page.getByText("This card changed. Your note was kept.", { exact: true })).toBeVisible();
  await button("Ask").click();
  await expect(ask).toHaveValue("");
  await ask.fill("What changed?");
  await expect(button("Leave note & clear")).toHaveCount(0);
  await button("Leave note").click();
  await expect(note).toHaveValue("Check this tomorrow.");
  await button("Ask").click();
  await expect(ask).toHaveValue("What changed?");
});

test("phone replies keep scheduling under More in every composer mode", async (t) => {
  const { button } = await replyWithNotes(t);
  for (const mode of ["Ask", "Leave note", "Email"]) {
    if (mode !== "Ask") await button(mode).click();
    await expect(button("Send later")).toBeHidden();
    await button("More").click();
    await expect(button("Send later")).toBeInViewport();
    await button("More").click();
  }
});

test("polish keeps the unsent brief, limits the selected passage and rejects surrounding changes", async (t) => {
  const { page, review, body, subject, instruction, requests } = await start(t);
  await body.fill("😀 go go today");
  await body.focus();
  await body.evaluate((field) => {
    if (field instanceof HTMLTextAreaElement) field.setSelectionRange(6, 6);
  });
  await body.press("Shift+ArrowRight");
  await body.press("Shift+ArrowRight");
  assert.equal(
    await body.evaluate(
      (field) => field instanceof HTMLTextAreaElement && field.value.slice(field.selectionStart, field.selectionEnd),
    ),
    "go",
  );
  await expect(review.getByText(/Only change.*go/i)).toBeVisible();
  await review.getByRole("button", { name: "Warmer" }).click();
  await expect(review.getByText("Review the selected wording")).toBeVisible();
  await expect(body).toHaveValue("😀 go go today");
  assert.match(String(requests[0]?.instruction), /Warmer.*only.*6.*8/is);
  await page.route(`**${rewrites}/*`, (route) =>
    route.fulfill({ json: { state: "answered", subject: original.subject, body: "😀 go please go today" } }),
  );
  await review.getByRole("button", { name: "Shorter" }).click();
  await expect(body).toHaveValue("😀 go please go today");
  await expect(subject).toHaveValue(original.subject);
  await expect(instruction).toHaveValue("Keep it short");
  await review.getByRole("button", { name: "More direct" }).click();
  await expect.poll(() => requests.length).toBe(3);
  assert.equal(requests[2]?.instruction, "More direct");
  assert.equal(requests[2]?.body, "😀 go please go today");
});

test("native multiline insertion keeps all code points and never submits on input or blur", async (t) => {
  const { page, instruction, rewrite, requests, review } = await start(t);
  await instruction.fill("");
  await instruction.dispatchEvent("compositionstart");
  await page.keyboard.insertText("Go");
  await instruction.dispatchEvent("compositionend");
  const paste = `\n${"😀".repeat(3997)}`;
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
  await page.evaluate((text) => navigator.clipboard.writeText(text), paste);
  await instruction.press("ControlOrMeta+V");
  await expect(instruction).toHaveValue(`Go${paste}`);
  await expect(rewrite).toBeEnabled();
  await page.keyboard.insertText("!");
  await instruction.blur();
  await expect(instruction).toHaveValue(`Go${paste}!`);
  await expect(review.getByText(/4,000/)).toBeVisible();
  await expect(rewrite).toBeDisabled();
  assert.equal(requests.length, 0);
});

test("Cancel, mode change and switching away from a question retain preview and Undo", async (t) => {
  const { page, state, card, review, body, holdRewrite, instruction, rewrite, undo, requests } = await start(t);
  const survey = {
    ...draftCard(),
    item_id: `reply_draft:${id(21)}`,
    source_id: id(21),
    reply_draft_id: id(21),
    card_id: "conversation:2",
    title: "Reply to the surveyor",
    source_activity: { ...mailSource, id: id(41), sender: "surveyor@example.test", subject: "Survey notes" },
  };
  Object.assign(state, { otherDraft: { ...state.draft, draft_id: id(21), body: "Survey notes." } });
  state.items = [draftCard(), survey];
  await refreshOnReturn(page);
  const other = page.getByRole("button", { name: survey.title });
  await expect(other).toBeVisible();
  const button = (name: string) => review.getByRole("button", { name, exact: true });
  await rewrite.click();
  await expect(body).toHaveValue(answer.body);
  await instruction.fill("Add a date");
  const first = await holdRewrite();
  await button("Cancel").click();
  await lateAnswer(first);
  const second = await holdRewrite();
  await button("Ask").click();
  await lateAnswer(second);
  await button("Email").click();
  assert.notEqual(requests[1]?.idempotency_key, requests[2]?.idempotency_key);
  const third = await holdRewrite();
  await third.fulfill({ json: { state: "clarify", need: "time" } });
  await expect(review.getByText(/What time/)).toBeVisible();
  await expect(button("Send reply")).toBeDisabled();
  await other.click();
  await button("Email").click();
  await expect(instruction).toHaveValue("");
  await expect(button("Send reply")).toBeEnabled();
  await instruction.fill("Keep survey details");
  const late = await holdRewrite();
  await card.click();
  await button("Email").click();
  await lateAnswer(late, "Late survey answer");
  await expect(review.getByText(/What time/)).toHaveCount(0);
  await expect(button("Send reply")).toBeEnabled();
  await expect(instruction).toHaveValue("Add a date");
  await expect(body).toHaveValue(answer.body);
  await undo.click();
  await expect(body).toHaveValue(original.body);
  await other.click();
  await expect(instruction).toHaveValue("Keep survey details");
  await button("Edit").click();
  await expect(body).toHaveValue("Survey notes.");
  await expect(undo).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const)
  for (const [width, height] of [
    [1440, 900],
    [1280, 640],
    [1920, 1080],
    [390, 844],
  ] as const)
    test(`Email footer stays in view at ${width} in ${theme}`, async (t) => {
      const { page, review, body, instruction } = await start(t, width, height, theme);
      await body.fill("Can we visit Thursday?\nWill the rear door be open?");
      await review.locator(".v2-pane-body").evaluate((node) => (node.scrollTop = 0));
      await instruction.focus();
      await expect(review.locator(".home-ask-doc-host textarea")).toHaveCount(1);
      const send = review.getByRole("button", { name: "Send reply" });
      const screenshots = process.env.UI_SCREENSHOT_DIR;
      if (screenshots)
        await page.screenshot({ path: `${screenshots}/reply-${width}-${theme}.png`, animations: "disabled" });
      await expect(review.locator(".home-recipients")).toBeInViewport();
      await expect(review.getByRole("button", { name: "Discard" })).toBeInViewport({ ratio: 1 });
      await body.fill("Can we visit Thursday?\n".repeat(30));
      await expect(send).toBeInViewport({ ratio: 1 });
      await expect(instruction).toBeInViewport({ ratio: 1 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (width === 390) {
        const later = review.getByRole("button", { name: "Send later" });
        await expect(later).toBeHidden();
        await review.getByRole("button", { name: "More", exact: true }).click();
        await expect(later).toBeInViewport();
        assert.ok(
          await review
            .locator(".home-ask-doc-host button:visible")
            .evaluateAll((buttons) => buttons.every((b) => b.getBoundingClientRect().height >= 44)),
        );
      } else assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), height);
    });

test("a changed source invalidates writing even if the saved version did not change", async (t) => {
  const { page, review, state, holdRewrite, body } = await start(t);
  const route = await holdRewrite();
  state.items = [{ ...draftCard(), base_version: "1:1:inbox" }, step(7, "New source")];
  await refreshOnReturn(page);
  await expect(page.getByRole("button", { name: "New source" })).toBeVisible();
  await lateAnswer(route);
  await expect(body).toHaveValue(original.body);
  await expect(review.getByRole("button", { name: "Send reply" })).toBeDisabled();
  await review.getByRole("button", { name: "Review draft" }).click();
  await expect(review.getByRole("button", { name: "Send reply" })).toBeEnabled();
});

test("Email works before Edit and a question stays open while correcting the brief", async (t) => {
  const { page, review, body, instruction, holdRewrite, rewrite } = await start(t);
  await review.getByRole("button", { name: "Discard" }).click();
  await expect(body).toHaveCount(0);
  const held = await holdRewrite();
  await held.fulfill({ json: { state: "clarify", need: "amount" } });
  await expect(review.getByText(/What amount/)).toBeVisible();
  await instruction.fill("Use the quoted amount");
  await expect(review.getByRole("button", { name: "Send reply" })).toBeDisabled();
  await rewrite.click();
  await expect(body).toHaveValue(answer.body);
  await expect(page.getByRole("button", { name: "Send reply" })).toBeEnabled();
});

test("a refused save retains the preview without allowing approval after ownership is lost", async (t) => {
  const { page, review, body, rewrite, submissions } = await start(t);
  await rewrite.click();
  await expect(body).toHaveValue(answer.body);
  await page.route("**/mcp", (route) => {
    const { id, params } = route.request().postDataJSON();
    if (params.name !== "edit-engine-home-draft") return route.fallback();
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify({ error: "email_draft_not_owner", http_status: 403 }) }],
        },
      },
    });
  });
  await review.getByRole("button", { name: "Save draft" }).click();
  await expect(review.getByText(/owning verified partner/)).toBeVisible();
  await expect(body).toHaveValue(answer.body);
  await expect(review.getByRole("button", { name: "Send reply" })).toBeDisabled();
  assert.deepEqual(submissions, []);
});

test("the same reply in a different filter rejects the previous poll", async (t) => {
  const { page, body, card, holdRewrite, review } = await start(t);
  const route = await holdRewrite();
  await page
    .locator(".home-queue")
    .getByRole("button", { name: /^Email 1/ })
    .click();
  await expect(review.getByText("Waiting for Doc")).toHaveCount(0);
  await card.click();
  await lateAnswer(route);
  await expect(body).toHaveValue(original.body);
});

test("the dock leaves room for the queue and the reply decision", async (t) => {
  const { page, review, instruction } = await start(t, 1280, 640);
  await instruction.blur();
  await page.keyboard.press("Alt+j");
  await expect(page.locator("#docCompanion")).toBeVisible();
  await expect(review.getByRole("button", { name: "Send reply" })).toBeInViewport({ ratio: 1 });
  assert.ok(await page.locator(".home-queue").evaluate((queue) => queue.clientWidth >= 300));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 1280);
});

test("the phone keyboard leaves the composer and decision visible", async (t) => {
  const { page, review, instruction } = await start(t, 390, 844);
  await instruction.focus();
  await page.evaluate(() => {
    const viewport = window.visualViewport;
    if (!viewport) throw Error("No visual viewport");
    Object.defineProperty(viewport, "height", { configurable: true, value: innerHeight - 290 });
    viewport.dispatchEvent(new Event("resize"));
  });
  await expect
    .poll(() =>
      review.getByRole("button", { name: "Send reply" }).evaluate((button) => button.getBoundingClientRect().bottom),
    )
    .toBeLessThanOrEqual(554);
  await expect(instruction).toBeInViewport({ ratio: 1 });
});
