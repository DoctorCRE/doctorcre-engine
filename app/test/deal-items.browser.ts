import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Request } from "playwright";
import { buildArtifact } from "../scripts/artifact.ts";
import { createQaServer } from "../scripts/qa-fixture-server.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium } from "./browser-harness.ts";

// v2 controls are 28px on a fine pointer (tokens.css sets --touch to 28px there) and 44px on touch.
const controlFloor = (width: number) => (width > 760 ? 28 : 44);
const root = new URL("../", import.meta.url);

for (const width of [390, 1280])
  test(`a checklist item opens its own sheet and preserves an unsent instruction at ${width}px`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const seed: { deals: { id: string }[] } = JSON.parse(await readFile(new URL("data/board-seed.json", root), "utf8"));
    const deal = seed.deals.find((d) => d.id === "d14");
    if (!deal) throw Error("Missing checklist fixture deal");
    Object.assign(deal, {
      name: "Dr. Demo's Sample Deal, multidisciplinary practice",
      short_name: "Dr. Demo's Sample Deal",
      phase: "Research",
      workspace_kind: "team",
      operating_state: "active",
      account_client_id: null,
      items: [
        {
          id: "demo-intro",
          title: "Vendor Introductions",
          due_on: "2026-10-01",
          status: "open",
          source_ref: "capture:demo",
          bullets: [
            { date: "2026-09-11", kind: "call", text: "Lender introduction discussed." },
            { date: null, kind: "suggestion", text: "Arrange a short call." },
          ],
        },
        { id: "demo-study", title: "Prelim Market Study", status: "open", bullets: [] },
        { id: "demo-etl", title: "ETL not completed", status: "open", bullets: [] },
      ],
    });

    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== "http://localhost") return route.abort();
      if (url.pathname === "/data/board-seed.json") return route.fulfill({ json: seed });
      if (url.pathname.startsWith("/api/") || url.pathname === "/app-release") return route.fulfill({ json: {} });
      const file = url.pathname === "/deals" ? "pipeline.html" : url.pathname.slice(1);
      try {
        return route.fulfill({
          body: await readFile(new URL(file, root)),
          contentType: /\.m?js$/.test(file)
            ? "text/javascript"
            : file.endsWith(".css")
              ? "text/css"
              : file.endsWith(".json")
                ? "application/json"
                : "text/html",
        });
      } catch {
        return route.fulfill({ status: 404, body: "" });
      }
    });
    await page.goto("http://localhost/deals");
    const card = page.locator('.kanban-column [data-id="d14"]');
    await card.waitFor({ timeout: 15000 });
    assert.equal(await card.locator("h4").textContent(), "Dr. Demo's Sample Deal, multidisciplinary practice");
    assert.equal(await card.locator("ol li").count(), 0);
    await card.locator(".card-open").click();
    const snapshot = page.getByRole("region", { name: "Deal snapshot" });
    await snapshot.waitFor();
    assert.equal(await snapshot.locator("ol li").count(), 3);
    const itemsFit = await snapshot.locator("ol button").evaluateAll(
      (buttons, floor) =>
        buttons.every((button) => {
          const { width, height } = button.getBoundingClientRect();
          return width >= floor && height >= floor && button.scrollWidth <= button.clientWidth;
        }),
      controlFloor(width),
    );
    assert.ok(itemsFit, "item titles wrap inside their buttons and keep a full-size target");
    assert.equal(await card.locator(".owner").getAttribute("title"), "Owner: Joe");
    assert.equal(await card.locator(".next-line,.vendor-pills,.auto-move").count(), 0);
    await mkdir(new URL("out/test-artifacts/deal-items/", root), { recursive: true });
    await snapshot.screenshot({ path: new URL(`out/test-artifacts/deal-items/${width}-snapshot.png`, root).pathname });
    const itemButton = snapshot.getByRole("button", { name: "Vendor Introductions", exact: true });
    if (width > 760) {
      await itemButton.focus();
      await itemButton.press("Enter");
    } else await itemButton.click();
    const sheet = page.getByRole("dialog", { name: "Vendor Introductions", exact: true });
    await sheet.waitFor();
    const sheetBox = await sheet.boundingBox();
    if (!sheetBox) throw Error("Missing item sheet bounds");
    const sheetWidth = sheetBox.width;
    assert.ok(
      sheetWidth <= 560,
      `an item sheet stays narrow enough for short facts (${sheetWidth}px, ${await sheet.getAttribute("class")})`,
    );
    assert.equal(
      await sheet.locator("section li").first().textContent(),
      "2026-09-11 · Lender introduction discussed.",
    );
    assert.equal(await sheet.locator("section p").count(), 0);
    assert.equal(await sheet.evaluate((n) => n.scrollWidth <= n.clientWidth), true);
    await page.screenshot({ path: new URL(`out/test-artifacts/deal-items/${width}-detail.png`, root).pathname });
    await sheet.getByLabel("Tell Dr. CRE").fill("Arrange the introduction tomorrow.");
    assert.equal(await sheet.getByRole("button", { name: "Save instruction" }).isDisabled(), true);
    const sheetText = await sheet.textContent();
    if (sheetText === null) throw Error("Missing item sheet text");
    assert.match(sheetText, /Not submitted\. This control cannot send a request to Dr\. CRE\./);
    assert.equal(await sheet.getByLabel("Tell Dr. CRE").inputValue(), "Arrange the introduction tomorrow.");
    await sheet.getByRole("button", { name: "Mark done", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("[data-item-status]")?.textContent === "Item marked done");
    await page.waitForFunction(
      () => document.querySelectorAll("#recordPanel .deal-opening-snapshot ol li").length === 2,
    );
    await sheet.getByRole("button", { name: "Close item" }).click();
    assert.equal(await snapshot.isVisible(), true);
    assert.deepEqual(errors, []);
  });

test("a signed-in deal item restores its instruction after browser Back and Forward until cancelled", async (t) => {
  const outDir = temporaryDirectory("deal-item-draft-", t);
  await buildArtifact({ root: fileURLToPath(root), outDir });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.request.post(`${server.origin}/api/test/seed`, { data: { namespace: "deal-item-draft", viewer: "joe" } });
  const item = { id: "sample-item", title: "Review the sample floor plan", status: "open" };
  let heldRead: PromiseWithResolvers<void> | undefined;
  const isItemRead = (request: Request) =>
    request.url().endsWith("/mcp") && request.postDataJSON()?.params?.name === "get-deal-room";
  await page.route("**/mcp", async (route) => {
    if (!isItemRead(route.request())) return route.continue();
    if (heldRead) await heldRead.promise;
    const response = await route.fetch();
    const rpc = await response.json();
    const content = rpc.result.content[0];
    content.text = JSON.stringify({ ...JSON.parse(content.text), items: [item] });
    await route.fulfill({ response, json: rpc });
  });
  await page.route("**/draft-history-start", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Start</title>" }),
  );
  await page.goto(`${server.origin}/draft-history-start`);
  const dealUrl = `${server.origin}/deals?mode=live&deal=qa-deal-1`;
  const itemUrl = `${dealUrl}&item=${item.id}`;
  await page.goto(itemUrl);
  const sheet = page.getByRole("dialog", { name: item.title, exact: true });
  const instruction = sheet.getByRole("textbox", { name: "Tell Dr. CRE" });
  const text = "Bring the sample floor plan to the review.";
  await instruction.fill(text);

  await page.goBack();
  assert.equal(await page.title(), "Start");
  await page.goForward();
  assert.equal(await instruction.inputValue(), text);

  // The dialog hides before its close event clears the draft, so wait for the event itself.
  await page.evaluate(() =>
    document
      .querySelector("dialog.deal-item-sheet")
      ?.addEventListener("close", () => document.documentElement.setAttribute("data-item-closed", ""), { once: true }),
  );
  await page.keyboard.press("Escape");
  await page.locator("html[data-item-closed]").waitFor({ state: "attached" });
  await page.reload();
  assert.equal(await instruction.inputValue(), "");

  for (const cancel of ["Close item", "Escape"])
    await t.test(`${cancel} clears a retained draft before the item read finishes`, async () => {
      await page.goto(itemUrl);
      await instruction.fill(text);
      await page.goto(dealUrl);
      const openItem = page
        .getByRole("region", { name: "Deal snapshot" })
        .getByRole("button", { name: item.title, exact: true });
      await openItem.waitFor();
      heldRead = Promise.withResolvers<void>();
      try {
        await Promise.all([page.waitForRequest(isItemRead), openItem.click()]);
        const loading = page.getByRole("dialog", { name: "Deal item", exact: true });
        await loading.getByText("Updating…", { exact: true }).waitFor();
        if (cancel === "Escape") await page.keyboard.press("Escape");
        else await loading.getByRole("button", { name: cancel, exact: true }).click();
        await page.waitForFunction((id) => document.activeElement?.getAttribute("data-deal-item") === id, item.id);
      } finally {
        heldRead.resolve();
        heldRead = undefined;
      }
      await openItem.click();
      assert.equal(await instruction.inputValue(), "");
    });
});
