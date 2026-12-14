import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { chromium } from "./browser-harness.mjs";

const app = new URL("../", import.meta.url);
const fontPath = "/css/fonts/InterVariable.woff2";

test("all app page heads preload Inter and immediately follow tokens with primitives", async () => {
  const pages = (await readdir(app)).filter((name) => name.endsWith(".html"));
  for (const page of pages) {
    const [head] = (await readFile(new URL(page, app), "utf8")).split(/<\/head>/i);
    if (head === undefined) throw Error(`Missing HTML for ${page}`);
    if (/http-equiv="refresh"/.test(head)) continue;
    assert.match(
      head,
      /rel="preload" href="\/css\/fonts\/InterVariable\.woff2" as="font" type="font\/woff2" crossorigin/,
    );
    assert.match(head, /href="\/css\/tokens\.css">\s*<link rel="stylesheet" href="\/css\/primitives\.css">/);
    assert.doesNotMatch(head, /fonts\.(?:googleapis|gstatic)\.com/);
  }
});

test("the shipped Inter asset loads before application modules and supplies the full weight range", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: "font-preload", viewer: "joe", reset: true },
  });
  await page.route("**/js/**", (route) => route.abort());
  const fontResponse = page.waitForResponse((response) => new URL(response.url()).pathname === fontPath);
  await page.goto(`${server.origin}/settings`);
  const response = await fontResponse;
  assert.equal(response.ok(), true);
  assert.equal(response.headers()["content-type"], "font/woff2");
  const loaded = await page.evaluate(async () => {
    await document.fonts.load("500 14px Inter");
    return [...document.fonts].some(
      (font) => font.family === "Inter" && font.weight === "100 900" && font.status === "loaded",
    );
  });
  assert.equal(loaded, true);
});

test("the fixture-only gallery renders the state matrix in both themes", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => page.close());
  for (const theme of ["dark", "light"] satisfies ("light" | "dark")[]) {
    const response = await page.goto(`${server.origin}/states?theme=${theme}`);
    if (!response) throw Error("State gallery navigation returned no response");
    assert.equal(response.status(), 200);
    await page.locator("#stateRows tr").first().waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    assert.equal(await page.locator("#stateHead th").count(), 8);
    assert.equal(await page.locator("#stateRows tr").count(), 24);
  }
});

test("the reading pane keeps one decision visible as Details and Doc change", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`${server.origin}/states`);
  const pane = page.locator(".v2-pane").first();
  const details = pane.getByRole("button", { name: "Details", exact: true });
  const doc = pane.getByRole("button", { name: "Doc", exact: true });
  const primary = pane.locator(".v2-btn--primary:visible");
  assert.equal(await pane.getByRole("heading", { name: "Harbor Point" }).isVisible(), true);
  assert.equal(await primary.textContent(), "Mark paid");
  await doc.click();
  assert.equal(await primary.textContent(), "Confirm");
  await primary.click();
  await pane.getByRole("status").getByText("Saved").waitFor();
  await pane.getByRole("button", { name: "Undo", exact: true }).click();
  await primary.waitFor();
  assert.equal(await primary.textContent(), "Confirm");
  await details.click();
  assert.equal(await primary.textContent(), "Mark paid");
});
