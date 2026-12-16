import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page, Route } from "playwright";
import { quietLiveSocket } from "./browser-harness.mjs";
import {
  dashboard,
  draftCard,
  id,
  mailCard,
  useHomeSectionsArtifact as prepareHome,
  refreshOnReturn,
  step,
} from "./home-sections-fixture.mjs";

prepareHome();
const doc = "/api/engine/doc";
const target = { kind: "email", id: id(40), workflow: "email_reply" };
const turn = { id: id(81), state: "queued" };
const receipt = { conversation_id: id(80), turn };
const proposal = {
  kind: "reply_draft",
  target: { ref: { kind: "email", id: id(40) } },
  subject: "Tour",
  body: "Would Thursday work?",
};
async function open(
  t: TestContext,
  width = 1440,
  height = 900,
  theme: "light" | "dark" = "light",
  draft_id: string | null = null,
) {
  const fixture = await dashboard(t, width, theme);
  const page: Page = fixture.page;
  await quietLiveSocket(page);
  await page.setViewportSize({ width, height });
  fixture.state.items = [mailCard];
  Object.assign(fixture.state, { linkedDisposition: draftCard() });
  await page.route("**" + doc + "/email-compositions/" + id(40), (route) =>
    route.fulfill({
      json: {
        sender: "sender@example.test",
        cc: "partner@example.test",
        ask: "Can you send the plan?",
        draft_id,
      },
    }),
  );
  await page.route("**" + doc + "/email-compositions", (route) => route.fulfill({ status: 202, json: receipt }));
  await page.route("**" + doc + "/conversations/" + id(80), (route) =>
    route.fulfill({
      json: {
        turns: [
          { ...turn, state: "answered", answer: { kind: "answer", proposal } },
          { id: id(83), state: "answered", answer: { kind: "answer", proposal: { ...proposal, body: "Wrong turn" } } },
        ],
      },
    }),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
    }),
  );
  await fixture.open("/?mode=live");
  await page.getByRole("button", { name: mailCard.title }).first().click();
  const pane = page.locator(".home-focus-host");
  const button = (name: string) => pane.getByRole("button", { name, exact: true });
  await button("Email").click();
  const instructions = pane.getByRole("textbox", { name: "Email instructions" });
  if (!draft_id) await instructions.fill("Ask about Thursday.");
  return { page, fixture, pane, button, instructions };
}
test("Save draft keeps the edited reply open across a refresh until another move is selected", async (t) => {
  const { page, fixture, pane, button } = await open(t);
  Object.assign(fixture.state, { linkedDisposition: { ...draftCard(), card_id: "conversation:2" } });
  const sent = page.waitForRequest("**" + doc + "/email-compositions");
  await button("Write reply").click();
  assert.deepEqual((await sent).postDataJSON().target, target);
  const body = pane.getByRole("textbox", { name: "Message", exact: true });
  await expect(body).toHaveValue(proposal.body);
  await expect(button("Send reply")).toHaveCount(0);
  await page.route("**" + doc + "/email-rewrites", (route) => {
    const request = route.request().postDataJSON();
    assert.deepEqual(request.target, { kind: "proposal", turn_id: turn.id });
    return route.fulfill({ status: 202, json: { id: request.idempotency_key } });
  });
  await page.route("**" + doc + "/email-rewrites/*", (route) =>
    route.fulfill({ json: { state: "answered", subject: "Tour", body: "Thursday?" } }),
  );
  await button("Shorter").click();
  await expect(body).toHaveValue("Thursday?");
  await button("Undo").click();
  await expect(body).toHaveValue(proposal.body);
  await body.fill("Thursday afternoon?");
  await page.route("**" + doc + "/turns/" + turn.id + "/confirmation", (route) => {
    assert.deepEqual(route.request().postDataJSON().edits, { subject: "Tour", body: "Thursday afternoon?" });
    fixture.state.draft.body = "Thursday afternoon?";
    return route.fulfill({ json: { result: { kind: "reply_draft", id: id(20), existing: false } } });
  });
  await button("Save draft").click();
  await expect(pane.getByText("Thursday afternoon?", { exact: true })).toBeVisible();
  await expect(button("Send reply")).toBeEnabled();
  const task = step(7, "Check the site plan");
  fixture.state.items = [mailCard, task];
  await refreshOnReturn(page);
  const other = page.getByRole("button", { name: task.title });
  await expect(other).toBeVisible();
  await expect(button("Send reply")).toBeEnabled();
  await expect(pane.getByText("Thursday afternoon?", { exact: true })).toBeVisible();
  await other.click();
  await expect(pane.getByText(task.title, { exact: true })).toBeVisible();
  await expect(button("Send reply")).toHaveCount(0);
  await expect(page.getByRole("button", { name: draftCard().title })).toHaveCount(0);
  assert.equal(fixture.state.draftWrites.length, 0);
});

for (const existing of [false, true]) {
  test(`Edit keeps the second revision open for a ${existing ? "sweep-held" : "new"} first reply`, async (t) => {
    const { page, fixture, pane, button } = await open(t);
    const { state } = fixture;
    const card = { ...draftCard(), card_id: mailCard.card_id, suggestions: mailCard.suggestions };
    await page.route("**" + doc + "/turns/" + turn.id + "/confirmation", (route) => {
      if (!existing) {
        state.items = [card];
        state.draft.body = proposal.body;
      }
      Object.assign(state, { linkedDisposition: existing ? card : undefined });
      return route.fulfill({ json: { result: { kind: "reply_draft", id: id(20), existing } } });
    });
    await button("Write reply").click();
    await button("Save draft").click();
    await expect(button("Send reply")).toBeEnabled();
    await button("Edit").click();
    const body = pane.getByRole("textbox", { name: "Message", exact: true });
    await body.fill("Could we meet Friday instead?");
    if (existing)
      Object.assign(state, { linkedDisposition: { ...card, source_version: "2", base_version: "2:0:inbox" } });
    await button("Save draft").click();
    await expect(button("Send reply")).toBeEnabled();
    const task = step(7, "Check the site plan");
    state.items.push(task);
    await refreshOnReturn(page);
    await expect(page.getByRole("button", { name: task.title })).toBeVisible();
    await expect(pane.getByText("Could we meet Friday instead?", { exact: true })).toBeVisible();
    await expect(button("Send reply")).toBeEnabled();
    assert.equal(state.draft.version, 2);
  });
}

test("the dashboard takes over an opened reply and can retire it", async (t) => {
  const { page, fixture, pane, button } = await open(t, 1440, 900, "light", id(20));
  await button("Open draft").click();
  await expect(button("Send reply")).toBeEnabled();
  fixture.state.draft = { ...fixture.state.draft, version: 2, body: "Updated wording." };
  fixture.state.items = [mailCard, { ...draftCard(), source_version: "2", base_version: "2:0:inbox" }];
  await refreshOnReturn(page);
  await expect(pane.getByText("Updated wording.", { exact: true })).toBeVisible();
  fixture.state.items = [mailCard];
  await page.getByRole("button", { name: "Refresh Home" }).click();
  await expect(button("Send reply")).toHaveCount(0);
  await expect(page.getByRole("button", { name: draftCard().title })).toHaveCount(0);
});

test("a late draft read leaves the newly selected move open", async (t) => {
  const { page, fixture, pane, button } = await open(t, 1440, 900, "light", id(20));
  const task = step(7, "Review another plan");
  fixture.state.items = [mailCard, task];
  await refreshOnReturn(page);
  const other = page.getByRole("button", { name: task.title });
  await expect(other).toBeVisible();
  const pending = Promise.withResolvers<Route>();
  await page.route("**/mcp", (route) =>
    route.request().postDataJSON().params.name === "read-engine-home-card" ? pending.resolve(route) : route.fallback(),
  );
  await button("Open draft").click();
  const route = await pending.promise;
  await other.click();
  const finished = page.waitForEvent("requestfinished", (request) => request === route.request());
  await route.fallback();
  await finished;
  const updated = { ...task, title: "Review the updated plan" };
  fixture.state.items = [mailCard, updated];
  await page.getByRole("button", { name: "Refresh Home" }).click();
  await expect(pane.getByText(updated.title, { exact: true })).toBeVisible();
  await expect(button("Send reply")).toHaveCount(0);
});

test("cancel during reservation cancels the received turn without showing its answer", async (t) => {
  const { page, button, pane } = await open(t, 390, 844, "dark");
  const pending = Promise.withResolvers<Route>();
  await page.route("**" + doc + "/email-compositions", (route) => pending.resolve(route));
  await button("Write reply").click();
  const route = await pending.promise;
  const cancelled = page.waitForRequest("**" + doc + "/turns/" + turn.id + "/cancel");
  await page.route("**" + doc + "/turns/" + turn.id + "/cancel", (r) => r.fulfill({ status: 204 }));
  await button("Cancel").click();
  await route.fulfill({ status: 202, json: receipt });
  assert.deepEqual((await cancelled).postDataJSON(), {});
  await expect(pane.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
});

test("a racing draft opens before the next dashboard sweep with recoverable edits", async (t) => {
  const { page, fixture, pane, button, instructions } = await open(t, 1280, 640);
  await page.route(
    "**" + doc + "/conversations/" + id(80),
    (route) =>
      route.fulfill({
        json: {
          turns: [
            {
              ...turn,
              state: "answered",
              answer: { kind: "clarification", text: "What time should I include?", proposal: null },
            },
          ],
        },
      }),
    { times: 1 },
  );
  await button("Write reply").click();
  await expect(pane.getByText("What time should I include?")).toBeVisible();
  await expect(instructions).toHaveValue("Ask about Thursday.");
  await instructions.fill("Ask about Thursday at two.");
  await button("Write reply").click();
  await pane.getByRole("textbox", { name: "Message", exact: true }).fill("Two on Thursday?");
  await page.route("**" + doc + "/turns/" + turn.id + "/confirmation", (route) => {
    return route.fulfill({ json: { result: { kind: "reply_draft", id: id(20), existing: true } } });
  });
  await button("Save draft").click();
  await expect(pane.getByText(/edits weren’t saved/)).toBeVisible();
  await expect(pane.getByLabel("Unsaved message")).toHaveValue("Two on Thursday?");
  await expect(pane.getByText("First draft.", { exact: true })).toBeVisible();
  await button("Drop card").click();
  await expect(button("Write reply")).toBeVisible();
  await expect(button("Send reply")).toHaveCount(0);
  await expect(page.getByRole("button", { name: draftCard().title })).toHaveCount(0);
  assert.equal(fixture.state.draftWrites.length, 0);
});

test("the selected message opens an existing draft without reserving or sending", async (t) => {
  const { page, fixture, button } = await open(t, 390, 844, "light", id(20));
  await expect(button("Write reply")).toHaveCount(0);
  let writes = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/email-compositions")) writes++;
  });
  fixture.state.items = [draftCard(), mailCard];
  await button("Open draft").click();
  await expect(button("Send reply")).toBeVisible();
  assert.equal(writes, 0);
  assert.deepEqual(fixture.state.draftWrites, []);
});
test("starting over after polish restores the original reply instructions", async (t) => {
  const { button, instructions, page, pane } = await open(t);
  await button("Write reply").click();
  await page.route("**/email-rewrites", (r) => r.fulfill({ json: { id: r.request().postDataJSON().idempotency_key } }));
  await page.route("**/email-rewrites/*", (r) =>
    r.fulfill({ json: { state: "answered", subject: "Tour", body: "Thursday?" } }),
  );
  await button("Shorter").click();
  await expect(pane.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("Thursday?");
  await button("Start over").click();
  await expect(instructions).toHaveValue("Ask about Thursday.");
  await expect(button("Write reply")).toBeEnabled();
});
