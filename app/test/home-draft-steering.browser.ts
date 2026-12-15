import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page, Request, Route } from "playwright";
import { quietLiveSocket } from "./browser-harness.mjs";
import {
  dashboard,
  draftCard,
  useHomeSectionsArtifact as prepareHome,
  refreshOnReturn,
  step,
} from "./home-sections-fixture.mjs";

prepareHome();
const rewrites = "/api/engine/doc/draft-rewrites";
const isRewrite = (request: Request) => request.method() === "POST" && new URL(request.url()).pathname === rewrites;
const original = { subject: "  Re: Scope ", body: "  Unsaved text.\n\nThank you.  " };
const answer = { state: "answered", subject: "Scope", body: "Revised." } as const;

async function start(t: TestContext) {
  const fixture = await dashboard(t, 1440, "light");
  const page: Page = fixture.page;
  await quietLiveSocket(page);
  const draft = draftCard();
  const second = step(7, "Check another card");
  fixture.state.items = [draft, second];
  const requests: Record<string, unknown>[] = [];
  const submissions: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/submission") || r.postData()?.includes("submit-engine-home-draft"))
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
  const review = page.getByRole("region", { name: `Details for ${draft.title}` });
  await review.getByRole("button", { name: "Edit", exact: true }).click();
  const subject = review.getByRole("textbox", { name: "Subject", exact: true });
  const body = review.getByRole("textbox", { name: "Message", exact: true });
  await subject.fill(original.subject);
  await body.fill(original.body);
  const instruction = review.getByRole("textbox", { name: "Ask Doc to rewrite" });
  await instruction.fill("Keep it short");
  const rewrite = review.getByRole("button", { name: "Rewrite", exact: true });
  const undo = review.getByRole("button", { name: "Undo rewrite" });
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

test("Enter previews unsaved text, Undo restores it exactly and only Save draft writes a revision", async (t) => {
  const { page, state, review, subject, body, instruction, rewrite, undo, requests, submissions } = await start(t);
  await instruction.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert.equal(requests.length, 0);
  await instruction.press("Enter");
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
  await rewrite.click();
  await expect(body).toHaveValue(answer.body);
  await review.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Saved as a draft. Nothing was sent.", { exact: true })).toBeVisible();
  assert.equal(state.draftWrites.length, 1);
  assert.equal(state.draftWrites[0]?.version, 1);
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
    else await other.click();
    await lateAnswer(route);
    if (change === "switching") await card.click();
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
