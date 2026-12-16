import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import type { TestContext } from "node:test";
import test from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { componentDocument } from "./component-document.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

declare const window: Window & {
  zoomBlurs: number;
  cspViolations: string[];
  zoomFixture: { layout: { stage: { second: object } }; deals: HTMLElement; actions: number; shell: Shell };
};

type Shell = { unmount(): void; update(layout: object): void };

const {
  handleDoctorcreRequest,
}: { handleDoctorcreRequest(request: Request, env: { ASSETS: { fetch(): Promise<Response> } }): Promise<Response> } =
  await import(import.meta.resolve("../src/worker.js"));

async function fixture(t: TestContext) {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => {
    window.cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => window.cspViolations.push(event.violatedDirective));
  });
  const secured = await handleDoctorcreRequest(new Request(`${server.origin}/invoices`), {
    ASSETS: { fetch: async () => new Response("") },
  });
  await componentDocument(page, server.origin, {
    // Playwright stringifies supplied header values, including a missing policy.
    headers: { "content-security-policy": String(secured.headers.get("content-security-policy")) },
    dispose: (page) => page.evaluate(() => window.zoomFixture?.shell.unmount()),
  });
  await page.evaluate(async () => {
    const path = "/js/ui-zoom.generated.js";
    const {
      mountZoomableWorkspace,
    }: { mountZoomableWorkspace(options: { container: HTMLElement; panels: object[]; layout: object }): Shell } =
      await import(path);
    document.body.innerHTML =
      '<main id="original"><section id="deals"><label>Draft<input id="draft"></label><button id="act">Act</button></section><section id="today">Today content<button id="today-action">Today action</button></section></main><div id="workspace"></div>';
    const workspace = document.getElementById("workspace");
    if (!workspace) throw Error("Missing workspace");
    workspace.style.height = "600px";
    const tabs = (id: string, panels: string[]) => ({ kind: "tabs", id, panels, active: panels[0] });
    const layout = {
      version: 1,
      stage: {
        kind: "split",
        id: "columns",
        axis: "horizontal",
        ratio: 0.7,
        first: tabs("main", ["deals"]),
        second: tabs("aside", ["today"]),
      },
    };
    const panels = ["deals", "today"].map((id) => ({
      id,
      title: id === "deals" ? "Deals" : "Today",
      node: document.getElementById(id),
    }));
    const deals = panels[0]?.node;
    if (!deals) throw Error("Missing deals panel");
    window.zoomFixture = {
      layout,
      deals,
      actions: 0,
      shell: mountZoomableWorkspace({ container: workspace, panels, layout }),
    };
    document.getElementById("act")?.addEventListener("click", () => window.zoomFixture.actions++);
  });
  await page.waitForFunction(() =>
    [...document.styleSheets].some((sheet) => sheet.href?.endsWith("/css/workspace-zoom.css")),
  );
  return page;
}

const group = (page: Page, id: string) =>
  page.getByRole("region", { name: `Workspace panel group ${id}`, exact: true });

test("group zoom fills the stage and Escape restores proportions without replacing drafts or focus", async (t) => {
  const page = await fixture(t);
  const original = required(await group(page, "main").boundingBox());
  await page.locator("#draft").fill("Keep this unsaved draft");
  await page.locator("#draft").evaluate((input: HTMLInputElement) => {
    input.focus();
    input.setSelectionRange(2, 7);
    window.zoomBlurs = 0;
    input.addEventListener("blur", () => window.zoomBlurs++);
  });
  await group(page, "main")
    .locator(".workspace-tabs")
    .evaluate((tabs) => tabs.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  const zoomed = required(await group(page, "main").boundingBox());
  assert.ok(zoomed.width > original.width + 100);
  assert.equal(await group(page, "aside").isVisible(), false);
  assert.deepEqual(
    await page.locator("#draft").evaluate((input: HTMLInputElement) => ({
      focused: input === document.activeElement,
      start: input.selectionStart,
      end: input.selectionEnd,
      blurs: window.zoomBlurs,
    })),
    { focused: true, start: 2, end: 7, blurs: 0 },
  );
  await page.keyboard.press("Escape");
  assert.deepEqual(await group(page, "main").boundingBox(), original);
  assert.equal(await group(page, "aside").isVisible(), true);
  assert.equal(await page.locator("#draft").inputValue(), "Keep this unsaved draft");
  assert.equal(await page.locator("#deals").evaluate((node) => node === window.zoomFixture.deals), true);
  await page.getByRole("button", { name: "Act", exact: true }).click();
  assert.equal(await page.evaluate(() => window.zoomFixture.actions), 1);
  await page.getByRole("button", { name: "Zoom Deals group", exact: true }).focus();
  await page.keyboard.press("Enter");
  assert.equal(await group(page, "aside").isVisible(), false);
  for (let index = 0; index < 6; index++) {
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("#today-action").evaluate((node) => node === document.activeElement), false);
  }
  await page.getByRole("button", { name: "Return to workspace", exact: true }).click();
  assert.deepEqual(await group(page, "main").boundingBox(), original);
  await mkdir("out/test-artifacts/workspace-zoom", { recursive: true });
  await page.getByRole("button", { name: "Zoom Deals group", exact: true }).click();
  await page.screenshot({ path: "out/test-artifacts/workspace-zoom/group.png" });
  assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
});
test("layout updates and disposal retain the live panels and clear a removed zoom target", async (t) => {
  const page = await fixture(t);
  await page.getByRole("button", { name: "Zoom Deals group", exact: true }).click();
  await page.evaluate(() => {
    const { shell, layout } = window.zoomFixture;
    shell.update({ ...layout, stage: { ...layout.stage, ratio: 0.4 } });
  });
  assert.equal(await group(page, "aside").isVisible(), false);
  await page.getByRole("button", { name: "Return to workspace", exact: true }).click();
  const [first, second] = await page
    .locator(".workspace-group")
    .evaluateAll((groups) => groups.map((group) => group.getBoundingClientRect().width));
  assert.ok(Math.abs(required(first) / (required(first) + required(second)) - 0.4) < 0.01);
  await page.getByRole("button", { name: "Zoom Deals group", exact: true }).click();
  await page.evaluate(() =>
    window.zoomFixture.shell.update({ version: 1, stage: window.zoomFixture.layout.stage.second }),
  );
  assert.equal(await page.getByRole("button", { name: "Return to workspace", exact: true }).count(), 0);
  assert.equal(await group(page, "aside").isVisible(), true);
  await page.evaluate(() => window.zoomFixture.shell.unmount());
  assert.deepEqual(await page.locator("#original > section").evaluateAll((nodes) => nodes.map((node) => node.id)), [
    "deals",
    "today",
  ]);
  assert.equal(await page.locator("#workspace > *").count(), 0);
  assert.equal(await page.locator('link[href="/css/workspace-zoom.css"]').count(), 0);
});

test("Escape closes an active panel dialog before returning from group zoom", async (t) => {
  const page = await fixture(t);
  await page.getByRole("button", { name: "Zoom Deals group", exact: true }).click();
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.innerHTML = "<label>Dialog draft<input></label>";
    document.getElementById("deals")?.append(dialog);
    dialog.showModal();
  });
  await page.getByRole("textbox", { name: "Dialog draft" }).fill("Dialog unsaved draft");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("dialog").isVisible(), false);
  assert.equal(await group(page, "aside").isVisible(), false);
  assert.equal(await page.getByRole("button", { name: "Return to workspace", exact: true }).isVisible(), true);
  await page.getByRole("button", { name: "Return to workspace", exact: true }).focus();
  await page.keyboard.press("Escape");
  assert.equal(await group(page, "aside").isVisible(), true);
});
