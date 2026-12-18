import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import test from "node:test";
import { JSDOM } from "jsdom";
import { uiBundle } from "../scripts/ui-bundle.mjs";
import { chromium } from "./browser-harness.ts";
import { componentDocument } from "./component-document.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

declare const window: Window & {
  workspaceBlurs: number;
  cspViolations: string[];
  workspaceFixture: {
    shell: Shell;
    deals?: HTMLElement;
    actions?: number;
    layout?: (axis: string) => object;
    tabs?: (id: string, ids: string[], active?: string) => object;
  };
};

type WorkspaceModule = {
  mountWorkspace(options: { container: HTMLElement | null; panels: object[]; layout: object }): Shell;
};
type Shell = { unmount(): void; update(layout: object): void };

const {
  handleDoctorcreRequest,
}: { handleDoctorcreRequest(request: Request, env: { ASSETS: { fetch(): Promise<Response> } }): Promise<Response> } =
  await import(import.meta.resolve("../src/worker.js"));

const workspaceBundle = await uiBundle(
  (path) => readFile(new URL("../" + path, import.meta.url), "utf8"),
  "src/ui/workspace-shell.tsx",
);
const workspaceUrl = `data:text/javascript;base64,${workspaceBundle.toString("base64")}`;

const tabs = (id: string, panels: string[], active = panels[0]) => ({ kind: "tabs", id, panels, active });
const initial = () => ({ version: 1, stage: tabs("main", ["deals", "leads"]) });

let workspaceModule = 0;
async function fixture(t: TestContext) {
  const dom = new JSDOM(
    '<main id="original"><section id="deals"><input id="draft"><button id="act">Act</button></section><section id="leads">Leads content</section></main><div id="workspace"></div>',
  );
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  const ui: WorkspaceModule = await import(`${workspaceUrl}#workspace=${++workspaceModule}`);
  let shell: Shell | undefined;
  t.after(() => {
    shell?.unmount();
    dom.window.close();
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  });
  const document = dom.window.document;
  const container = document.getElementById("workspace");
  const panels = ["deals", "leads"].map((id) => ({
    id,
    title: id === "deals" ? "Deals" : "Leads",
    node: required(document.getElementById(id)),
  }));
  return {
    document,
    panels,
    mount: (layout: object, supplied: object[] = panels): Shell =>
      (shell = ui.mountWorkspace({ container, panels: supplied, layout })),
  };
}

test("workspace tabs show the original selected panel and retain drafts and listeners", async (t) => {
  const { document, panels, mount } = await fixture(t);
  const deals = required(panels[0]).node;
  const input = required(deals.querySelector("input"));
  input.value = "Keep this unsaved draft";
  let actions = 0;
  required(deals.querySelector("button")).addEventListener("click", () => actions++);
  mount(initial());
  assert.equal(document.getElementById("deals"), deals);
  assert.equal(deals.hidden, false);
  assert.equal(required(panels[1]).node.hidden, true);
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("#workspace [aria-pressed]")];
  assert.equal(required(buttons[0]).textContent, "Deals");
  required(buttons[1]).click();
  assert.equal(deals.hidden, true);
  assert.equal(required(panels[1]).node.hidden, false);
  assert.equal(required(buttons[1]).getAttribute("aria-pressed"), "true");
  required(buttons[0]).click();
  assert.equal(input.value, "Keep this unsaved draft");
  required(deals.querySelector("button")).click();
  assert.equal(actions, 1);
});

test("moves and split collapse keep the focused draft, then disposal restores original placement and visibility", async (t) => {
  const { document, panels, mount } = await fixture(t);
  required(panels[1]).node.hidden = true;
  const shell = mount(initial());
  const draft = required(document.querySelector<HTMLInputElement>("#draft"));
  draft.value = "Still typing";
  draft.focus();
  draft.setSelectionRange(2, 7);
  shell.update({
    version: 1,
    stage: {
      kind: "split",
      id: "columns",
      axis: "horizontal",
      ratio: 0.7,
      first: tabs("main", ["leads"]),
      second: tabs("aside", ["deals"]),
    },
  });
  assert.equal(document.activeElement, draft);
  assert.deepEqual([draft.selectionStart, draft.selectionEnd], [2, 7]);
  assert.equal(document.getElementById("deals"), required(panels[0]).node);
  shell.update({ version: 1, stage: tabs("aside", ["deals", "leads"]) });
  assert.equal(document.activeElement, draft);
  assert.equal(draft.value, "Still typing");
  shell.update({ version: 1, stage: null });
  assert.equal(required(panels[0]).node.isConnected, true);
  assert.equal(required(panels[0]).node.hidden, true);
  assert.match(required(document.getElementById("workspace")).textContent, /No panels open/);
  shell.update(initial());
  assert.equal(document.getElementById("deals"), required(panels[0]).node);
  draft.focus();
  shell.unmount();
  assert.deepEqual(
    [...required(document.getElementById("original")).children],
    panels.map((panel) => panel.node),
  );
  assert.equal(required(panels[0]).node.hidden, false);
  assert.equal(required(panels[1]).node.hidden, true);
  assert.equal(required(document.getElementById("workspace")).childNodes.length, 0);
  assert.equal(document.activeElement, draft);
  assert.equal(document.querySelector('link[href="/css/workspace-shell.css"]'), null);
  shell.unmount();
  assert.throws(() => shell.update(initial()), /unmounted/);
});

test("invalid registry, unknown panels and malformed layouts fail before changing the page", async (t) => {
  const { document, panels, mount } = await fixture(t);
  const original = required(document.getElementById("original"));
  const source = original.innerHTML;
  for (const registry of [
    [required(panels[0]), required(panels[0])],
    [required(panels[0]), { ...required(panels[1]), node: required(panels[0]).node }],
    [required(panels[0]), { id: "draft", title: "Draft", node: document.getElementById("draft") }],
    [{ id: "outer", title: "Outer", node: document.body }],
  ]) {
    assert.throws(() => mount(initial(), registry));
    assert.equal(original.innerHTML, source);
  }
  assert.throws(() => mount({ version: 1, stage: tabs("main", ["unknown"]) }));
  assert.equal(original.innerHTML, source);
  const container = required(document.getElementById("workspace"));
  container.remove();
  assert.throws(() => mount(initial()));
  document.body.append(container);
  assert.equal(original.innerHTML, source);
  const shell = mount(initial());
  const before = required(document.getElementById("workspace")).innerHTML;
  for (const layout of [
    { version: 2, stage: null },
    { version: 1, stage: tabs("main", ["unknown"]) },
    { version: 1, stage: tabs("main", ["deals", "deals"]) },
  ]) {
    assert.throws(() => shell.update(layout));
    assert.equal(required(document.getElementById("workspace")).innerHTML, before);
  }
});

test("selecting a tab preserves the untouched group scroll and fires no input blur", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/test/workspace-shell.js{,?v=*}", (route) =>
    route.fulfill({ contentType: "text/javascript", body: workspaceBundle }),
  );
  await componentDocument(page, server.origin, {
    dispose: (page) => page.evaluate(() => window.workspaceFixture?.shell.unmount()),
  });
  await page.evaluate(async () => {
    const path = "/test/workspace-shell.js";
    const { mountWorkspace }: WorkspaceModule = await import(path);
    document.body.innerHTML =
      '<main><section id="deals">Deals</section><section id="leads">Leads</section><section id="today"><input aria-label="Untouched draft"><div id="today-scroll" style="height:60px;overflow:auto"><div style="height:2000px">Today</div></div></section><div id="workspace" style="display:flex;height:400px"></div></main>';
    const panels = ["deals", "leads", "today"].map((id) => ({ id, title: id, node: document.getElementById(id) }));
    const tabs = (id: string, panels: string[]) => ({ kind: "tabs", id, panels, active: panels[0] });
    window.workspaceFixture = {
      shell: mountWorkspace({
        container: document.getElementById("workspace"),
        panels,
        layout: {
          version: 1,
          stage: {
            kind: "split",
            id: "columns",
            axis: "horizontal",
            ratio: 0.5,
            first: tabs("main", ["deals", "leads"]),
            second: tabs("aside", ["today"]),
          },
        },
      }),
    };
  });
  await page.waitForFunction(() =>
    [...document.styleSheets].some((sheet) => sheet.href?.endsWith("/css/workspace-shell.css")),
  );
  assert.equal(await page.getByRole("region", { name: "Workspace panel group main", exact: true }).count(), 1);
  assert.equal(await page.getByRole("region", { name: "Workspace panel group aside", exact: true }).count(), 1);
  await page.getByRole("textbox", { name: "Untouched draft" }).fill("Keep typing");
  await page.getByRole("textbox", { name: "Untouched draft" }).evaluate((input: HTMLInputElement) => {
    window.workspaceBlurs = 0;
    input.addEventListener("blur", () => window.workspaceBlurs++);
    const scroll = document.getElementById("today-scroll");
    if (!scroll) throw Error("Missing scroll panel");
    scroll.scrollTop = 500;
  });
  const state = () =>
    page.getByRole("textbox", { name: "Untouched draft" }).evaluate((input: HTMLInputElement) => ({
      scrollTop: document.getElementById("today-scroll")?.scrollTop,
      blurs: window.workspaceBlurs,
      focused: document.activeElement === input,
      draft: input.value,
    }));
  const before = await state();
  assert.deepEqual(before, { scrollTop: 500, blurs: 0, focused: true, draft: "Keep typing" });
  // DOM activation isolates render-induced blur from a pointer's normal focus transfer.
  await page
    .getByRole("button", { name: "leads", exact: true })
    .evaluate((button: HTMLButtonElement) => button.click());
  assert.equal(await page.locator("#leads").isVisible(), true);
  assert.deepEqual(await state(), before);
  await page.evaluate(() => window.workspaceFixture.shell.unmount());
});

for (const width of [390, 1280])
  test(`stage layout keeps live panels through selection, movement and resize under CSP at ${width}px`, async (t) => {
    const server = await fixtureServer();
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.addInitScript(() => {
      window.cspViolations = [];
      document.addEventListener("securitypolicyviolation", (event) =>
        window.cspViolations.push(event.violatedDirective),
      );
    });
    await page.route("**/invoices", async (route) => {
      const response = await route.fetch();
      const secured = await handleDoctorcreRequest(new Request(`${server.origin}/css/workspace-shell.css`), {
        ASSETS: { fetch: async () => new Response("") },
      });
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          "content-security-policy": required(secured.headers.get("content-security-policy")),
        },
        body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/system.css"><title>Workspace fixture</title><main id="original"><section id="deals"><label>Draft<input id="draft"></label><button id="act">Act</button></section><section id="leads">Leads content</section><section id="today">Today content</section></main><div id="workspace"></div>',
      });
    });
    await page.route("**/test/workspace-shell.js{,?v=*}", (route) =>
      route.fulfill({ contentType: "text/javascript", body: workspaceBundle }),
    );
    const response = await page.goto(`${server.origin}/invoices`);
    assert.match(required(required(response).headers()["content-security-policy"]), /style-src 'self'(;|$)/);
    await page.evaluate(async () => {
      const path = "/test/workspace-shell.js";
      const { mountWorkspace }: WorkspaceModule = await import(path);
      const container = document.getElementById("workspace");
      if (!container) throw Error("Missing workspace");
      container.style.display = "flex";
      container.style.height = "600px";
      const panels = ["deals", "leads", "today"].map((id) => ({
        id,
        title: id === "deals" ? "Deals" : id === "leads" ? "Leads" : "Today",
        node: document.getElementById(id),
      }));
      const deals = panels[0]?.node;
      if (!deals) throw Error("Missing deals panel");
      let actions = 0;
      deals.querySelector("button")?.addEventListener("click", () => actions++);
      const tabs = (id: string, ids: string[], active = ids[0]) => ({ kind: "tabs", id, panels: ids, active });
      const layout = (axis: string) => ({
        version: 1,
        stage: {
          kind: "split",
          id: "columns",
          axis,
          ratio: axis === "horizontal" ? 0.7 : 0.25,
          first: tabs("main", ["deals", "leads"]),
          second: tabs("aside", ["today"]),
        },
      });
      const shell = mountWorkspace({ container, panels, layout: layout("horizontal") });
      window.workspaceFixture = {
        shell,
        deals,
        get actions() {
          return actions;
        },
        layout,
        tabs,
      };
    });
    await page.waitForFunction(() =>
      [...document.styleSheets].some((sheet) => sheet.href?.endsWith("/css/workspace-shell.css")),
    );
    const ratio = async (axis: string) =>
      page.locator(".workspace-shell > .workspace-split > .workspace-branch").evaluateAll((branches, axis) => {
        const [first, second] = branches.map((node) => node.getBoundingClientRect());
        if (!first || !second) throw Error("Missing workspace branch");
        return axis === "horizontal"
          ? first.width / (first.width + second.width)
          : first.height / (first.height + second.height);
      }, axis);
    assert.ok(Math.abs((await ratio("horizontal")) - 0.7) < 0.01);
    const divider = page.getByRole("separator", { name: "Resize panels", exact: true });
    await divider.waitFor({ timeout: 1500 });
    assert.equal(await divider.getAttribute("aria-orientation"), "vertical");
    await divider.focus();
    await page.keyboard.press("ArrowRight");
    assert.ok(Math.abs((await ratio("horizontal")) - 0.75) < 0.01);
    assert.equal(await divider.evaluate((node) => node === document.activeElement), true);
    await page.keyboard.press("ArrowUp");
    assert.ok(Math.abs((await ratio("horizontal")) - 0.75) < 0.01);
    await page.keyboard.press("Home");
    assert.ok(Math.abs((await ratio("horizontal")) - 0.01) < 0.01);
    await page.keyboard.press("End");
    assert.ok(Math.abs((await ratio("horizontal")) - 0.99) < 0.01);
    await page.keyboard.press("ArrowRight");
    assert.equal(await divider.getAttribute("aria-valuenow"), "99");
    await page.keyboard.press("ArrowLeft");
    const box = required(await divider.boundingBox());
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x - 50, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    assert.ok((await ratio("horizontal")) < 0.94);

    await page.getByRole("button", { name: "Leads", exact: true }).focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#deals").isVisible(), false);
    assert.equal(await page.locator("#leads").isVisible(), true);
    await page.getByRole("button", { name: "Deals", exact: true }).click();
    await page.locator("#draft").fill("A synthetic unsaved draft");
    await page.locator("#draft").focus();
    await page.evaluate(() => {
      const { shell, tabs } = window.workspaceFixture;
      if (!tabs) throw Error("Missing tab layout");
      shell.update({
        version: 1,
        stage: {
          kind: "split",
          id: "rows",
          axis: "vertical",
          ratio: 0.25,
          first: tabs("main", ["leads"]),
          second: tabs("aside", ["today", "deals"], "deals"),
        },
      });
    });
    assert.ok(Math.abs((await ratio("vertical")) - 0.25) < 0.01);
    assert.equal(await divider.getAttribute("aria-orientation"), "horizontal");
    await divider.focus();
    await page.keyboard.press("ArrowDown");
    assert.ok(Math.abs((await ratio("vertical")) - 0.3) < 0.01);
    const rowBox = required(await divider.boundingBox());
    await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + 60, { steps: 4 });
    await page.mouse.up();
    assert.ok((await ratio("vertical")) > 0.35);
    await page.locator("#draft").focus();

    assert.equal(await page.locator("#draft").evaluate((node) => node === document.activeElement), true);
    assert.equal(await page.locator("#draft").inputValue(), "A synthetic unsaved draft");
    assert.equal(await page.locator("#deals").evaluate((node) => node === window.workspaceFixture.deals), true);
    await page.getByRole("button", { name: "Act", exact: true }).click();
    assert.equal(await page.evaluate(() => window.workspaceFixture.actions), 1);
    assert.equal(await page.locator("#deals, #leads, #today").count(), 3);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await mkdir("out/test-artifacts/workspace-shell", { recursive: true });
    await page.screenshot({ path: `out/test-artifacts/workspace-shell/stage-${width}.png` });
    await page.evaluate(() => window.workspaceFixture.shell.unmount());
    assert.deepEqual(await page.locator("#original > section").evaluateAll((nodes) => nodes.map((node) => node.id)), [
      "deals",
      "leads",
      "today",
    ]);
    assert.equal(await page.locator("#workspace > *").count(), 0);
    assert.deepEqual(await page.evaluate(() => window.cspViolations), []);
  });
