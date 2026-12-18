import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { expect } from "@playwright/test";
import { validateLeadDetail, validateLeadWorkspace } from "../src/ui/js/leads-client.ts";
import { chromium } from "./browser-harness.ts";
import { routeLeads } from "./leads-browser-fixture.ts";
import { required } from "./test-values.ts";

type Evidence = Record<string, unknown> & { kind: string; flag_id: string };
type Research = Record<string, unknown> & { evidence: Evidence[]; next_step: string };
type Detail = Record<string, unknown> & { id: string; research?: Research };
type Recording = { leads: { id: string }[]; detail: Detail & { research: Research } };
type LeadsApp = {
  state: { identityReady: boolean; detailId: string };
  refresh(): Promise<unknown>;
  dispose(): void;
  readDetail(id: string, options: { open: boolean }): Promise<unknown>;
};
declare const window: Window &
  typeof globalThis & {
    researchApp: LeadsApp;
    researchClose: Promise<void>;
    app: LeadsApp;
    pendingResearch: Promise<unknown>;
  };

const renderedText = "innerText";

const recording: Recording = JSON.parse(
  await readFile(new URL("./fixtures/research-kind-filter/recordings.json", import.meta.url), "utf8"),
);
validateLeadWorkspace(recording);
validateLeadDetail(recording.detail, required(recording.leads[0]).id);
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
      let reads = 0,
        writes = 0;
      let reject = false;
      let restoring = false;
      await routeLeads(page, {
        onRead: () => reads++,
        onWrite: () => writes++,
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
                evidence: [{ ...required(recording.detail.research.evidence[0]), observed_at: "not-a-date" }],
              },
            };
          const next = structuredClone(recording.detail);
          const { id } = required(row);
          next.id = id;
          if (id !== recording.detail.id) next.research.evidence = [];
          if (args.correspondence_cursor) {
            next.correspondence = [
              { id: "older", kind: "email_in", occurred_at: "2026-09-01T12:00:00Z", summary: "Older", detail: "Older" },
            ];
            next.correspondence_page = { total: 3, has_more: false, next_cursor: null };
          }
          validateLeadDetail(next, id);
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
      const selector = panel.getByLabel("Finding kind", { exact: true });
      await selector.waitFor();
      const kinds = [...new Set(recording.detail.research.evidence.map((e) => e.kind).filter((k) => k.trim()))];
      assert.deepEqual(await selector.locator("option").allTextContents(), ["All finding kinds", ...kinds]);
      const calls = reads;
      await selector.focus();
      const firstKind = required(kinds[0]);
      await selector.press(firstKind.charAt(0));
      await selector.press("Tab");
      const chosen = await selector.inputValue();
      assert.equal(chosen, firstKind);
      assert.deepEqual(
        await panel.locator("li").evaluateAll((nodes: HTMLElement[]) => nodes.map((n) => n.dataset.flagId)),
        recording.detail.research.evidence.filter((e) => e.kind === chosen).map((e) => e.flag_id),
      );
      assert.match(await panel[renderedText](), /Needs review/);
      assert.equal(reads, calls);
      assert.equal(writes, 0);
      await selector.selectOption("");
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
      await selector.selectOption(firstKind);
      const before = await panel[renderedText]();
      await page.locator("#load-correspondence").click();
      await page
        .locator(".correspondence")
        .getByText(/^Older on Sep 1(?:, 2026)?$/)
        .waitFor();
      assert.equal(await panel[renderedText](), before, "history repaint preserves dates and selected kind");
      assert.equal(await selector.inputValue(), firstKind);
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

test("recorded research replays its pinned producer through the consumed parser", async () => {
  const { stripTypeScriptTypes } = await import("node:module");
  const source = await readFile(new URL("./fixtures/research-kind-filter/producer.txt", import.meta.url), "utf8");
  const { researchSummary }: { researchSummary(evidence: Evidence[], now: number): Research } = await import(
    "data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(source)).toString("base64")
  );
  const provenance: { clock: string } = JSON.parse(
    await readFile(new URL("./fixtures/research-kind-filter/provenance.json", import.meta.url), "utf8"),
  );
  const detail = structuredClone(recording.detail);
  detail.research = researchSummary(detail.research.evidence, Date.parse(provenance.clock));
  assert.deepEqual(detail.research, recording.detail.research);
  validateLeadDetail(detail, detail.id);
});

test("refresh invalidation, empty subset, missing research, auth denial and suspension", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  let research: Research | undefined = structuredClone(recording.detail.research);
  await routeLeads(page, {
    getBoard: () => recording,
    getDetail: (row) => {
      const detail: Detail = structuredClone(recording.detail);
      const { id } = required(row);
      detail.id = id;
      if (research === undefined) delete detail.research;
      else detail.research = research;
      validateLeadDetail(detail, id);
      return detail;
    },
  });
  await page.route("**/leads", async (route) => {
    const html = await readFile(new URL("../leads.html", import.meta.url), "utf8");
    await route.fulfill({
      contentType: "text/html",
      body: html.replace(
        '<script type="module" src="/js/ui-leads-workspace-app.generated.js"></script>',
        '<script type="module">const board=document.getElementById("leadBoard");board.id="fixtureBoard";const {mountLeadsWorkspace}=await import("/js/ui-leads-workspace-app.generated.js");board.id="leadBoard";window.app=mountLeadsWorkspace();</script>',
      ),
    });
  });
  await page.goto("http://localhost/leads");
  await page.locator("[data-open]").first().click();
  const panel = page.locator("#sourcedResearch"),
    select = panel.getByLabel("Finding kind", { exact: true });
  const kind = required(research.evidence[0]).kind;
  await select.selectOption(kind);
  await expect(panel.locator("li")).toHaveCount(research.evidence.filter((item) => item.kind === kind).length);
  await page.evaluate(() => window.app.readDetail(window.app.state.detailId, { open: false }));
  assert.equal(await select.inputValue(), kind);
  research = { ...research, evidence: research.evidence.filter((item) => item.kind !== kind) };
  await page.evaluate(() => window.app.readDetail(window.app.state.detailId, { open: false }));
  assert.equal(await select.inputValue(), "");
  await select.evaluate((el: HTMLSelectElement) => {
    el.add(new Option("Unavailable fixture kind", "absent"));
    el.value = "absent";
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await panel.getByText("No matching findings.", { exact: true }).waitFor();
  assert.match(await panel[renderedText](), /Needs review/);
  research = { ...research, evidence: [] };
  await page.evaluate(() => window.app.readDetail(window.app.state.detailId, { open: false }));
  await panel.getByText("No sourced findings.", { exact: true }).waitFor();
  assert.match(await panel[renderedText](), /Needs review/);
  research = undefined;
  await page.evaluate(() => window.app.readDetail(window.app.state.detailId, { open: false }));
  await panel.getByText("Sourced research was not included in this read.", { exact: true }).waitFor();
  research = structuredClone(recording.detail.research);
  await page.evaluate(() => window.app.readDetail(window.app.state.detailId, { open: false }));
  await select.selectOption(required(research.evidence[0]).kind);
  const reading = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  await page.route("**/mcp", async (route) => {
    if (route.request().postDataJSON()?.params?.arguments?.lead_id) {
      reading.resolve();
      await gate.promise;
    }
    return route.fallback();
  });
  await page.evaluate(() => {
    window.pendingResearch = window.app.readDetail(window.app.state.detailId, { open: false });
  });
  await reading.promise;
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  assert.equal(await panel.count(), 0);
  gate.resolve();
  await page.evaluate(() => window.pendingResearch);
  assert.equal(await panel.count(), 0, "page suspension retires the late read");
  await page.evaluate(() => window.app.readDetail(window.app.state.detailId, { open: false }));
  await select.selectOption(required(research.evidence[0]).kind);
  await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
  assert.equal(await panel.count(), 0);
  await page.evaluate(() => window.app.dispose());
});
