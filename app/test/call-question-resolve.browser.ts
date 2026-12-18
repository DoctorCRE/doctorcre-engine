import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import test from "node:test";
import { JSDOM } from "jsdom";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

type FetchCall = (
  url: string,
  init: { method: string; body: string; headers: Record<string, string> },
) => Promise<unknown>;
type CallModule = {
  createCallMode(options: {
    root: Document;
    client(): object;
    fetchImpl: FetchCall;
    postCallClient: object;
    setInterval?(): number;
    clearInterval?(): void;
  }): {
    state: { eligibility: string; postCall: { session: string; status: string; report: object } };
    render(): void;
    handleClick(target: EventTarget | null): Promise<void>;
    refreshPostCall(): Promise<void>;
    dispose(): void;
  };
};
type ReviewModule = { createPostCallClient(options: { fetchImpl?: FetchCall; loopbackUrl?: string }): object };

const { createCallMode }: CallModule = await import(new URL("../src/ui/js/call-mode.ts", import.meta.url).href);
const { CALL_MODE_URL, CALL_MODE_HEADER }: { CALL_MODE_URL: string; CALL_MODE_HEADER: Record<string, string> } =
  await import(new URL("../src/ui/js/post-call-client.ts", import.meta.url).href);
const { createPostCallClient }: ReviewModule = await import(
  new URL("../src/ui/js/post-call-review-client.ts", import.meta.url).href
);

async function review(t: TestContext, fetchImpl: FetchCall) {
  const dom = new JSDOM(await readFile(new URL("../index.html", import.meta.url), "utf8"));
  const ui = createCallMode({
    root: dom.window.document,
    client: () => ({}),
    fetchImpl,
    postCallClient: createPostCallClient({ fetchImpl }),
    setInterval: () => 1,
    clearInterval: () => {},
  });
  t.after(() => {
    ui.dispose();
    dom.window.close();
  });
  ui.state.eligibility = "available";
  ui.state.postCall = {
    ...ui.state.postCall,
    session: "demo-session",
    status: "review_ready",
    report: { review_questions: [{ id: "demo-question", question: "Which suite?", resolved: false }] },
  };
  ui.render();
  return { ui, doc: dom.window.document, Event: dom.window.Event };
}

test("resolving a review question renders the returned resolution read-only", async (t) => {
  const requests: unknown[] = [];
  const { ui, doc, Event } = await review(t, async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return {
      ok: true,
      json: async () => ({
        report: {
          review_questions: [
            { id: "demo-question", question: "Which suite?", resolved: true, resolution: "Suite 200 <confirmed>" },
          ],
        },
        status: { state: "filed" },
      }),
    };
  });
  const field = doc.querySelector<HTMLTextAreaElement>("[data-question-resolution]");
  assert.ok(field, "Unresolved questions offer a resolution field");
  field.value = "Suite 200 <confirmed>";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await ui.handleClick(doc.querySelector<HTMLButtonElement>("[data-resolve-question]"));
  assert.deepEqual(requests, [
    {
      url: `${CALL_MODE_URL}/api/post-call/questions/demo-question/resolve`,
      body: { session: "demo-session", resolution: "Suite 200 <confirmed>" },
      headers: { "content-type": "application/json", ...CALL_MODE_HEADER },
    },
  ]);
  assert.match(required(doc.querySelector("#postCallReport")).textContent, /Suite 200 <confirmed>/);
  assert.equal(doc.querySelector<HTMLButtonElement>("[data-resolve-question]"), null);
  assert.equal(doc.querySelector("#postCallReport confirmed"), null);
  assert.equal(ui.state.postCall.status, "filed");
});

test("an already resolved question shows a plain notice and refreshes the report", async (t) => {
  const requests: unknown[] = [];
  const { ui, doc, Event } = await review(t, async (_url, init) => {
    requests.push(init.method || "GET");
    return init.method === "POST"
      ? { ok: false, status: 409, json: async () => ({ error: "already_resolved" }) }
      : {
          ok: true,
          json: async () => ({
            status: { state: "filed" },
            report: {
              review_questions: [
                { id: "demo-question", question: "Which suite?", resolved: true, resolution: "Suite 300" },
              ],
            },
          }),
        };
  });
  const field = required(doc.querySelector<HTMLTextAreaElement>("[data-question-resolution]"));
  field.value = "Suite 200";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await ui.handleClick(doc.querySelector<HTMLButtonElement>("[data-resolve-question]"));
  assert.deepEqual(requests, ["POST", "GET"]);
  assert.match(required(doc.querySelector("#postCallReport")).textContent, /Already resolved/);
  assert.match(required(doc.querySelector("#postCallReport")).textContent, /Suite 300/);
  assert.equal(doc.querySelector<HTMLButtonElement>("[data-resolve-question]"), null);
});

test("empty and whitespace-only resolution text keeps Resolve disabled and sends nothing", async (t) => {
  const requests: unknown[] = [];
  const { ui, doc, Event } = await review(t, async (...args) => {
    requests.push(args);
  });
  assert.equal(required(doc.querySelector<HTMLButtonElement>("[data-resolve-question]")).disabled, true);
  const field = required(doc.querySelector<HTMLTextAreaElement>("[data-question-resolution]"));
  field.value = "   ";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  assert.equal(required(doc.querySelector<HTMLButtonElement>("[data-resolve-question]")).disabled, true);
  await ui.handleClick(doc.querySelector<HTMLButtonElement>("[data-resolve-question]"));
  assert.deepEqual(requests, []);
  field.value = "Suite 200";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  assert.equal(required(doc.querySelector<HTMLButtonElement>("[data-resolve-question]")).disabled, false);
  field.value = "";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  assert.equal(required(doc.querySelector<HTMLButtonElement>("[data-resolve-question]")).disabled, true);
});

test("a report read started during Resolve cannot restore the old unresolved question", async (t) => {
  let finishResolve: ((result: object) => void) | undefined, finishRead: ((result: object) => void) | undefined;
  const { ui, doc, Event } = await review(
    t,
    (_url, init) =>
      new Promise((resolve) => {
        if (init.method === "POST") finishResolve = resolve;
        else finishRead = resolve;
      }),
  );
  const field = required(doc.querySelector<HTMLTextAreaElement>("[data-question-resolution]"));
  field.value = "Suite 200";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const resolving = ui.handleClick(doc.querySelector<HTMLButtonElement>("[data-resolve-question]"));
  const reading = ui.refreshPostCall();
  required(finishResolve)({
    ok: true,
    json: async () => ({
      report: {
        review_questions: [{ id: "demo-question", question: "Which suite?", resolved: true, resolution: "Suite 200" }],
      },
      status: { state: "filed" },
    }),
  });
  await resolving;
  required(finishRead)({
    ok: true,
    json: async () => ({
      status: "review_ready",
      report: {
        review_questions: [{ id: "demo-question", question: "Which suite?", resolved: false }],
      },
    }),
  });
  await reading;
  assert.match(required(doc.querySelector("#postCallReport")).textContent, /Resolved · Suite 200/);
  assert.equal(doc.querySelector<HTMLButtonElement>("[data-resolve-question]"), null);
});

for (const width of [390, 1440])
  for (const theme of ["light", "dark"]) {
    test(`review question resolution at ${width}px in ${theme}`, async (t) => {
      const server = await fixtureServer();
      t.after(() => server.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 960 }, reducedMotion: "reduce" });
      const dialog = required(
        (await readFile(new URL("../index.html", import.meta.url), "utf8")).match(
          /<dialog id="callModeDialog"[\s\S]*?<\/dialog>/,
        ),
      )[0];
      const questions = [
        { id: "demo-question", question: "Which suite did the partners choose?", resolved: false },
        {
          id: "demo-reviewed",
          question: "Who will follow up?",
          resolved: true,
          resolution: "Joe will call the landlord.",
        },
      ];
      await page.route(`${server.origin}/question-review`, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<html data-theme="${theme}"><head><meta charset="utf-8"><link rel="stylesheet" href="/css/app.css"><link rel="stylesheet" href="/css/app-shell.css"></head><body>${dialog}</body></html>`,
        }),
      );
      await page.route(`${server.origin}/api/post-call/questions/demo-question/resolve`, async (route) => {
        const body = route.request().postDataJSON();
        assert.deepEqual(body, { session: "demo-session", resolution: "Suite 200" });
        questions[0] = { ...required(questions[0]), resolved: true, resolution: body.resolution };
        await route.fulfill({ json: { report: { review_questions: questions }, status: { state: "filed" } } });
      });
      await page.goto(`${server.origin}/question-review`);
      await page.evaluate(async (questions) => {
        const { createCallMode }: CallModule = await import(String("/js/ui-call-mode.generated.js"));
        const { createPostCallClient }: ReviewModule = await import(
          String("/js/ui-post-call-review-client.generated.js")
        );
        const ui = createCallMode({
          root: document,
          client: () => ({}),
          fetchImpl: (url, init) => fetch(new URL(url).pathname, init),
          postCallClient: createPostCallClient({ loopbackUrl: location.origin }),
        });
        ui.state.eligibility = "available";
        ui.state.postCall = {
          ...ui.state.postCall,
          session: "demo-session",
          status: "review_ready",
          report: { review_questions: questions },
        };
        ui.render();
        const dialog = document.querySelector<HTMLDialogElement>("#callModeDialog");
        if (!dialog) throw Error("Missing dialog");
        dialog.showModal();
        document.addEventListener("click", (event) => ui.handleClick(event.target));
      }, questions);
      const button = page.getByRole("button", { name: "Resolve", exact: true });
      assert.equal(await button.isDisabled(), true);
      await page.getByRole("textbox", { name: "Resolution" }).fill("Suite 200");
      assert.equal(await button.isEnabled(), true);
      const card = page.locator(".post-call-card.question").first();
      await card.scrollIntoViewIfNeeded();
      assert.equal(await card.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
      await mkdir("out/test-artifacts/call-question-resolve", { recursive: true });
      await page.screenshot({
        path: `out/test-artifacts/call-question-resolve/${width}-${theme}-pending.png`,
        fullPage: true,
      });
      await button.click();
      await card.getByText("Resolved", { exact: true }).waitFor();
      assert.match(required(await card.textContent()), /Suite 200/);
      assert.equal(await page.getByRole("textbox").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Resolve", exact: true }).count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({
        path: `out/test-artifacts/call-question-resolve/${width}-${theme}-resolved.png`,
        fullPage: true,
      });
    });
  }

test("poll preserves the focused resolution and cursor", async (t) => {
  const { ui, doc, Event } = await review(t, async () => ({
    ok: true,
    json: async () => ({
      status: "review_ready",
      report: { review_questions: [{ id: "demo-question", question: "Which suite?", resolved: false }] },
    }),
  }));
  const field = required(doc.querySelector<HTMLTextAreaElement>("[data-question-resolution]"));
  field.value = "Suite 200";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.focus();
  field.setSelectionRange(3, 5);
  await ui.refreshPostCall();
  const current = required(doc.querySelector<HTMLTextAreaElement>("[data-question-resolution]"));
  assert.equal(doc.activeElement, current);
  assert.equal(current.value, "Suite 200");
  assert.equal(current.selectionStart, 3);
  assert.equal(current.selectionEnd, 5);
  assert.equal(current.rows, 3);
});

test("other conflicts show the companion error", async (t) => {
  const { ui, doc, Event } = await review(t, async () => ({
    ok: false,
    status: 409,
    json: async () => ({ error: "disk unavailable" }),
  }));
  const field = required(doc.querySelector<HTMLTextAreaElement>("[data-question-resolution]"));
  field.value = "Suite 200";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await ui.handleClick(doc.querySelector<HTMLButtonElement>("[data-resolve-question]"));
  assert.match(required(doc.querySelector("#postCallReport")).textContent, /disk unavailable/);
  assert.doesNotMatch(required(doc.querySelector("#postCallReport")).textContent, /Already resolved/);
});
