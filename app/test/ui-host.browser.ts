import assert from "node:assert/strict";
// Workspace slice S1: the React node host moves a page's original node into a
// React-managed container. Nothing is cloned or re-rendered, so identity,
// listeners, drafts and ids survive the move ("nothing reloads when it moves").
import test from "node:test";
import { JSDOM } from "jsdom";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

const UI_BUNDLE = "/js/ui-zoom.generated.js";

let domModule = 0;
async function hostInDom() {
  const dom = new JSDOM(
    '<main id="slot"><p id="before"></p><section id="panel"><input id="draft"><button id="act">Act</button></section><p id="after"></p></main>',
  );
  // React DOM reads the browser globals when its module evaluates.
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  const { hostNode }: { hostNode(panel: HTMLElement): { unmount(): void } } = await import(
    `../js/ui-host.generated.js?jsdom=${++domModule}`
  );
  return { document: dom.window.document, hostNode, close: () => dom.window.close() };
}

test("the host moves the original node: same object, listener, draft and id", async (t) => {
  const { document, hostNode, close } = await hostInDom();
  t.after(() => {
    close();
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  });
  const panel = required(document.getElementById("panel"));
  let clicks = 0;
  required(panel.querySelector<HTMLButtonElement>("#act")).addEventListener("click", () => clicks++);
  required(panel.querySelector<HTMLInputElement>("#draft")).value = "unsaved draft";

  const root = hostNode(panel);

  const host = document.querySelector("[data-node-host]");
  assert.ok(host, "the React container is mounted");
  assert.equal(host.firstElementChild, panel, "the hosted node is the original object, not a copy");
  assert.equal(document.getElementById("panel"), panel);
  assert.equal(document.querySelectorAll<HTMLButtonElement>("#panel, #draft, #act").length, 3, "no duplicate ids");
  assert.equal(
    required(panel.querySelector<HTMLInputElement>("#draft")).value,
    "unsaved draft",
    "the draft survives the move",
  );
  required(panel.querySelector<HTMLButtonElement>("#act")).click();
  assert.equal(clicks, 1, "the listener bound before the move still fires");
  assert.equal(host.closest("#slot"), document.getElementById("slot"), "the host stands where the node stood");

  root.unmount();
  assert.equal(document.querySelector("[data-node-host]"), null);
  assert.equal(
    required(document.getElementById("before")).nextElementSibling?.nextElementSibling,
    panel,
    "unmount puts the node back in place",
  );
  assert.equal(panel.nextElementSibling, document.getElementById("after"));
  required(panel.querySelector<HTMLButtonElement>("#act")).click();
  assert.equal(clicks, 2);
});

// v2 retired the ?ui=react stage workspace: the shared shell never loads the zoom bundle, whatever the URL says.
test("the Invoices page ignores the retired ?ui=react stage flag", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    t.after(() => page.close());
    const bundleRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === UI_BUNDLE) bundleRequests.push(request.url());
    });
    await page.goto(`${server.origin}/invoices?ui=react`);
    await page.locator("[data-invoice]").first().waitFor();
    assert.equal(await page.locator(".workspace-shell, [data-node-host]").count(), 0, `${width}px has no stage host`);
    assert.equal(await page.locator(".invoice-workspace").count(), 1, `${width}px keeps one Invoices page`);
    assert.deepEqual(bundleRequests, [], `${width}px never requests the stage bundle`);
  }
});
