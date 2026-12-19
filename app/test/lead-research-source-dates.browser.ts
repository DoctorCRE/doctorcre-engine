import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { validateLeadDetail, validateLeadWorkspace } from "../src/ui/js/leads-client.ts";
import { chromium } from "./browser-harness.ts";
import type * as LeadsFixture from "./leads-browser-fixture.ts";

const renderedText = "innerText";

type FixtureOptions = NonNullable<Parameters<typeof LeadsFixture.routeLeads>[1]>;
const {
  routeLeads,
}: {
  routeLeads(
    page: Page,
    options: Omit<FixtureOptions, "getBoard"> & {
      getBoard: () => Promise<ReturnType<NonNullable<FixtureOptions["getBoard"]>>>;
    },
  ): Promise<void>;
} = await import(new URL("./leads-browser-fixture.ts", import.meta.url).href);

type Recording = {
  leads: [{ id: string }, ...{ id: string }[]];
  detail: {
    id: string;
    research: { next_step: string; evidence: { observed_at: string | null }[] };
    correspondence: { id: string; kind: string; occurred_at: string; summary: string; detail: string }[];
    correspondence_page: { total: number; has_more: boolean; next_cursor: string | null };
  };
};

type Workspace = {
  state: { identityReady: boolean };
  refresh(): Promise<void>;
  dispose(): void;
  readDetail(id: string, options?: { open: boolean }): Promise<void>;
};
type WorkspaceClient = {
  getActor(): Promise<string>;
  getWorkspace(): Promise<Recording>;
  getLeadDetail(): Promise<Recording>;
};

declare const window: Window &
  typeof globalThis & {
    researchApp: Workspace;
    researchClose: Promise<void>;
  };

const recording: Recording = JSON.parse(
  await readFile(new URL("./fixtures/lead-research-source-dates/recordings.json", import.meta.url), "utf8"),
);
validateLeadWorkspace(recording);
validateLeadDetail(recording.detail, recording.leads[0].id);
for (const width of [390, 1440])
  for (const theme of ["light", "dark"]) {
    test(`research dates and lifecycle ${width} ${theme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: "Asia/Tokyo" });
      page.setDefaultTimeout(5000);
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      let reject = false;
      let restoring = false;
      await routeLeads(page, {
        getBoard: async () => {
          // The board read starts beside the identity check, so the late close waits for verified identity.
          if (restoring) {
            await page.waitForFunction(() => window.researchApp.state.identityReady);
            await page.evaluate(async () => {
              await window.researchClose;
              const dialog = document.querySelector("#leadDetail");
              if (!dialog) throw Error("Missing lead detail dialog");
              dialog.dispatchEvent(new Event("close"));
            });
          }
          return recording;
        },
        getDetail: (row, args) => {
          if (reject)
            return {
              ...recording.detail,
              research: {
                ...recording.detail.research,
                evidence: [{ ...recording.detail.research.evidence[0], observed_at: "not-a-date" }],
              },
            };
          if (!row) throw Error("Missing requested lead in the recording");
          const next = structuredClone(recording.detail);
          next.id = row.id;
          if (row.id !== recording.detail.id) next.research.evidence = [];
          if (args.correspondence_cursor) {
            next.correspondence = [
              { id: "older", kind: "email_in", occurred_at: "2026-09-01T12:00:00Z", summary: "Older", detail: "Older" },
            ];
            next.correspondence_page = { total: 3, has_more: false, next_cursor: null };
          }
          validateLeadDetail(next, row.id);
          return next;
        },
      });
      await page.route("**/leads", async (route) => {
        const html = await readFile(new URL("../leads.html", import.meta.url), "utf8");
        const bootstrap = `<script type="module">const board=document.getElementById('leadBoard');board.id='fixtureBoard';const {mountLeadsWorkspace}=await import('/js/ui-leads-workspace-app.generated.js');board.id='leadBoard';window.researchApp=mountLeadsWorkspace();</script>`;
        await route.fulfill({
          contentType: "text/html",
          body: html.replace(
            '<script type="module" src="/js/ui-leads-workspace-app.generated.js"></script>',
            bootstrap,
          ),
        });
      });
      await page.goto("http://localhost/leads");
      await page.locator("[data-open]").first().click();
      const panel = page.locator("#sourcedResearch");
      await panel.waitFor();
      assert.equal(await panel.locator("li").count(), 4);
      const first = panel.locator("li").first();
      assert.equal(await first.locator("time").first().getAttribute("datetime"), "2026-11-06T01:00:00Z");
      assert.match(await first[renderedText](), /Observed.*Nov 5, 2026.*7:00.*PM/);
      assert.match(await first[renderedText](), /Expires on.*Feb 29, 2028/);
      assert.match(await panel.locator("li").nth(1)[renderedText](), /Expiry unrecorded/);
      assert.match(await panel.locator("li").nth(1)[renderedText](), /Nov 5, 2026.*7:00.*PM/);
      assert.match(
        await panel.locator("li").nth(2)[renderedText](),
        /Feb 29, 2024.*11:00.*PM.*Expiry date unavailable/s,
      );
      assert.match(
        await panel.locator("li").nth(3)[renderedText](),
        /Observed time unavailable.*Expiry date unavailable/s,
      );
      assert.ok(
        (await panel[renderedText]()).includes(recording.detail.research.next_step),
        "server outreach guidance preserved",
      );
      assert.match(await panel[renderedText](), /Needs review/);
      assert.match(await panel[renderedText](), /Nothing found/);
      assert.match(await panel[renderedText](), /Proposed correction/);
      assert.equal(await panel.locator(".research-expiry")[renderedText](), "Expired");
      assert.equal(await first.getByRole("link").getAttribute("href"), "https://example.test/source/0");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const before = await panel[renderedText]();
      await page.locator("#load-correspondence").click();
      await page
        .locator(".correspondence")
        .getByText(/^Older on Sep 1(?:, 2026)?$/)
        .waitFor();
      assert.equal(await panel[renderedText](), before, "history repaint preserves dates");
      await page.locator("#closeDetail").click();
      await page.locator("[data-open]").nth(1).click();
      await panel.getByText("No sourced findings.", { exact: true }).waitFor();
      assert.equal(await panel.locator("time").count(), 0, "lead switch clears dates");
      await page.locator("#closeDetail").click();
      reject = true;
      await page.locator("[data-open]").first().click();
      await page.locator("#detailBody [role=alert]").waitFor();
      assert.equal(await panel.count(), 0, "rejected detail clears dates");
      reject = false;
      await page.locator("#closeDetail").click();
      await page.locator("[data-open]").first().click();
      await panel.waitFor();
      await page.evaluate(() => {
        const dialog = document.querySelector("#leadDetail");
        if (!dialog) throw Error("Missing lead detail dialog");
        window.researchClose = new Promise<void>((resolve) => {
          dialog.addEventListener(
            "close",
            (event) => {
              event.stopImmediatePropagation();
              resolve();
            },
            { capture: true, once: true },
          );
        });
        window.dispatchEvent(new Event("doctorcre-session-invalidated"));
      });
      await panel.waitFor({ state: "detached" });
      restoring = true;
      await page.evaluate(() => window.researchApp.refresh());
      await panel.waitFor();
      await page.evaluate(() => window.researchApp.dispose());
      assert.equal(await panel.count(), 0, "disposal clears rendered dates");
    });
  }

async function openLead(t: TestContext, client: WorkspaceClient) {
  const { JSDOM } = await import("jsdom");
  const {
    mountLeadsWorkspace,
  }: {
    mountLeadsWorkspace(
      document: Document,
      client: WorkspaceClient,
      options: {
        mapFactory(): Promise<{ update(): void; dispose(): void }>;
      },
    ): Workspace;
  } = await import(new URL("../js/ui-leads-workspace-app.generated.js", import.meta.url).href);
  const dom = new JSDOM(await readFile(new URL("../leads.html", import.meta.url), "utf8"), {
    url: "https://example.test/leads",
    pretendToBeVisual: true,
  });
  const errors: Error[] = [];
  dom.virtualConsole.on("jsdomError", (error) => errors.push(error));
  const w = dom.window;
  w.HTMLDialogElement.prototype.showModal = w.HTMLDialogElement.prototype.show = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const cleanup = new DisposableStack();
  t.after(() => cleanup.dispose());
  cleanup.defer(() => assert.deepEqual(errors, []));
  for (const key of ["window", "document"] satisfies ("window" | "document")[]) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: w[key] });
    cleanup.defer(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  cleanup.defer(() => w.close());
  const app = mountLeadsWorkspace(w.document, client, { mapFactory: async () => ({ update() {}, dispose() {} }) });
  cleanup.defer(() => app.dispose());
  await app.refresh();
  const selectionChanged = once(w.document, "selectionchange");
  await app.readDetail(recording.detail.id);
  assert.equal(w.document.activeElement?.id, "detailTitle");
  await selectionChanged;
  return { app, w };
}

test("disposal clears rendered dates and ignores a late detail response", async (t) => {
  let resolveLate: ((value: Recording) => void) | undefined;
  let late = false;
  const client = {
    getActor: async () => "example-partner",
    getWorkspace: async () => structuredClone(recording),
    getLeadDetail: async () =>
      late
        ? new Promise<Recording>((resolve) => {
            resolveLate = resolve;
          })
        : structuredClone(recording),
    getQuietFollowUps: async () => ({
      schema_version: "quiet-follow-ups.v1",
      cadence: { lead_days: 45, vendor_days: 90 },
      proposals: [],
      sent: false,
      tasks_created: false,
    }),
  };
  const { app, w } = await openLead(t, client);
  assert.ok(w.document.querySelector("#sourcedResearch"));
  late = true;
  const pending = app.readDetail(recording.detail.id, { open: false });
  app.dispose();
  assert.equal(w.document.querySelector("#sourcedResearch"), null);
  if (!resolveLate) throw Error("Expected a pending lead detail read");
  resolveLate(structuredClone(recording));
  await pending;
  assert.equal(w.document.querySelector("#sourcedResearch"), null);
});

for (const closeAt of ["before identity", "after identity", "after reopen"]) {
  test(`research resumes when the suspended dialog close arrives ${closeAt}`, async (t) => {
    let releaseBoard: (() => void) | undefined;
    const { promise: readingBoard, resolve: boardStarted } = Promise.withResolvers<void>();
    let restoring = false;
    const client = {
      getActor: async () => "example-partner",
      getWorkspace: async () => {
        if (restoring) {
          const pending = new Promise<Recording>((resolve) => {
            releaseBoard = () => resolve(structuredClone(recording));
          });
          boardStarted();
          return pending;
        }
        return structuredClone(recording);
      },
      getLeadDetail: async () => structuredClone(recording),
    };
    const { app, w } = await openLead(t, client);
    assert.ok(w.document.querySelector("#sourcedResearch"));
    const dialog = w.document.querySelector("#leadDetail");
    if (!(dialog instanceof w.HTMLDialogElement)) throw Error("Missing lead detail dialog");
    w.dispatchEvent(new w.Event("doctorcre-session-invalidated"));
    assert.equal(w.document.querySelector("#sourcedResearch"), null);
    if (closeAt === "before identity") dialog.dispatchEvent(new w.Event("close"));
    restoring = true;
    const pending = app.refresh();
    await readingBoard;
    if (closeAt === "after identity") dialog.dispatchEvent(new w.Event("close"));
    if (!releaseBoard) throw Error("Expected a pending lead board read");
    releaseBoard();
    await pending;
    if (closeAt === "after reopen") dialog.dispatchEvent(new w.Event("close"));
    assert.equal(dialog.open, true, "restores the previously open lead");
    assert.equal(w.document.querySelectorAll("#sourcedResearch li").length, 4, "restores sourced research");
    dialog.close();
    dialog.dispatchEvent(new w.Event("close"));
    restoring = false;
    await app.refresh();
    assert.equal(dialog.open, false, "an explicit close stays closed");
  });
}
