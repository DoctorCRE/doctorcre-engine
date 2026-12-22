import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { chromium } from "./browser-harness.ts";
import { componentDocument } from "./component-document.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

async function open(t: TestContext, width: number) {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await componentDocument(page, server.origin, {
    owner: "dialog lifecycle",
    html: `<script type="module" src="/js/ui-doc-context.generated.js"></script><button id="first">First record</button><button id="second">Second record</button>
    <dialog id="jobDialog"><h2 id="jobTitle"></h2><div id="jobBody"></div><button id="jobClose">Close</button></dialog>`,
  });
  return page;
}

test("shared close cleanup runs only for true native closes and can be disposed", async (t) => {
  const page = await open(t, 1440);
  const result = await page.evaluate(async () => {
    const { onDialogClosed }: { onDialogClosed(dialog: HTMLDialogElement, cleanup: () => void): () => void } =
      await import(String("/js/ui-dialog-lifecycle.generated.js"));
    const dialog = document.querySelector<HTMLDialogElement>("#jobDialog");
    const trigger = document.getElementById("second");
    if (!dialog || !trigger) throw Error("Missing dialog or trigger");
    let selected: string | null = "first",
      cleanups = 0;
    const dispose = onDialogClosed(dialog, () => {
      selected = null;
      ++cleanups;
      trigger.focus();
    });
    const closed = () =>
      new Promise((resolve) => dialog.addEventListener("close", (event) => resolve(event.isTrusted), { once: true }));
    dialog.showModal();
    const stale = closed();
    dialog.close();
    dialog.showModal();
    selected = "second";
    await stale;
    const reopened = { selected, cleanups, open: dialog.open };
    const actual = closed();
    dialog.close();
    const trusted = await actual;
    const trueClose = { selected, cleanups, open: dialog.open, focus: document.activeElement?.id, trusted };
    dispose();
    dialog.showModal();
    const disposed = closed();
    dialog.close();
    await disposed;
    return { reopened, trueClose, afterDispose: cleanups };
  });
  assert.deepEqual(result.reopened, { selected: "second", cleanups: 0, open: true });
  assert.deepEqual(result.trueClose, { selected: null, cleanups: 1, open: false, focus: "second", trusted: true });
  assert.equal(result.afterDispose, 1);
});
