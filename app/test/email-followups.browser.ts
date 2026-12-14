import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import type { Locator } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";

function renderedText(locator: Locator) {
  return locator.evaluate((element, property: "innerText") => {
    if (!(element instanceof HTMLElement)) throw Error("Expected an HTML element for rendered text");
    return element[property];
  }, "innerText");
}

let outDir: string;
let server: Awaited<ReturnType<Awaited<ReturnType<typeof createQaServer>>["start"]>>;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
let origin: string;
before(async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  outDir = await temporaryDirectory("email-followups-");
  await buildArtifact({ root, outDir });
  server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  origin = server.origin;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  if (server) {
    await server.close();
  }
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

for (const width of [1440, 390]) {
  test(`deal email review scopes proposals, confirms and dismisses at ${width}px`, async (t) => {
    const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
    t.after(() => page.close());
    await page.addInitScript(() =>
      localStorage.setItem(
        "doctorcre.visual-preferences",
        JSON.stringify({ walkthroughSeen: { joe: true, dell: true } }),
      ),
    );
    await page.request.post(`${origin}/api/test/seed`, {
      data: { namespace: `deal-email-${width}`, viewer: "joe", reset: true },
    });
    const calls: { name: string; arguments: Record<string, unknown> }[] = [];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/mcp", (route) => {
      calls.push(route.request().postDataJSON().params);
      return route.continue();
    });
    await page.goto(`${origin}/deals?mode=live&deal=qa-deal-1`);
    const panel = page.locator("#recordPanel"),
      review = page.locator("#panelEmailFollowups");
    await review.getByText("Review source email", { exact: true }).click();
    await review.getByText("Please send the revised plan by November 3.", { exact: true }).waitFor();
    assert.equal(await review.locator("article").count(), 1);
    assert.doesNotMatch(await renderedText(review), /The tour is confirmed/);
    assert.ok(calls.some((call) => call.name === "list-email-proposals" && call.arguments.deal === "qa-deal-1"));
    await mkdir("out/test-artifacts/deal-email-followups", { recursive: true });
    await review.screenshot({ path: `out/test-artifacts/deal-email-followups/${width}-pending.png` });
    await review.getByRole("button", { name: "Confirm", exact: true }).click();
    await review.getByRole("button", { name: "Confirm change", exact: true }).waitFor();
    await review.screenshot({ path: `out/test-artifacts/deal-email-followups/${width}-preview.png` });
    await review.getByRole("button", { name: "Confirm change", exact: true }).click();
    await panel.locator(".deal-current-action strong").filter({ hasText: "Send the revised plan" }).waitFor();
    const preview = calls.find((call) => call.name === "preview-email-next-step");
    const confirm = calls.find((call) => call.name === "confirm-email-next-step");
    if (!preview || !confirm) throw Error("Missing email proposal preview or confirmation");
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(confirm.arguments).filter(([key]) => !["proposal_digest", "idempotency_key"].includes(key)),
      ),
      preview.arguments,
    );
    await page.getByRole("button", { name: "Back to deals", exact: true }).click();
    await page.waitForFunction(() => document.querySelector<HTMLElement>("#recordPanel")?.hidden === true);
    await page.locator('.kanban-column [data-id="qa-deal-2"] .card-open').click();
    await review.getByText("Review source email", { exact: true }).click();
    await review.getByText("The tour is confirmed for November 3.", { exact: true }).waitFor();
    assert.doesNotMatch(await renderedText(review), /Please send the revised plan/);
    await review.getByRole("button", { name: "Not now", exact: true }).click();
    await review.getByLabel("Optional note").fill("Synthetic tour later");
    await review.getByRole("button", { name: "Defer follow-up", exact: true }).click();
    await review
      .getByText(/Returns .*\d:\d\d [AP]M/)
      .first()
      .waitFor();
    await panel.getByRole("button", { name: "Refresh deal", exact: true }).click();
    await review.getByText("No email follow-ups.", { exact: true }).waitFor();
    assert.equal(calls.find((call) => call.name === "snooze-email-proposal")?.arguments.note, "Synthetic tour later");
    assert.equal(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    assert.deepEqual(errors, []);
  });
}

test("deal email review distinguishes unavailable from empty and clears proposals after session loss", async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() =>
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ walkthroughSeen: { joe: true, dell: true } }),
    ),
  );
  await page.request.post(`${origin}/api/test/seed`, {
    data: { namespace: "deal-email-recovery", viewer: "joe", reset: true },
  });
  let fail = true;
  await page.route("**/mcp", (route) => {
    if (fail && route.request().postDataJSON().params.name === "list-email-proposals")
      return route.fulfill({ status: 503, json: { error: "synthetic_outage" } });
    return route.continue();
  });
  await page.goto(`${origin}/deals?mode=live&deal=qa-deal-3`);
  const review = page.locator("#panelEmailFollowups");
  await review.getByText("Could not load email follow-ups.", { exact: true }).waitFor();
  assert.equal(await review.getByText("No email follow-ups.", { exact: true }).count(), 0);
  fail = false;
  await review.getByRole("button", { name: "Retry email follow-ups" }).click();
  await review.getByText("No email follow-ups.", { exact: true }).waitFor();
  await page.goto(`${origin}/deals?mode=live&deal=qa-deal-1`);
  await review.locator("article").waitFor();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("doctorcre-session-invalidated")));
  await page.waitForFunction(() => !document.querySelector("#panelEmailFollowups article"));
  assert.equal(
    await page
      .locator("#recordPanel")
      .getByText("Please send the revised plan by November 3.", { exact: true })
      .count(),
    0,
  );
});

test("deal email note survives Back and reload and clears on Cancel or submit", async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.addInitScript(() =>
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ walkthroughSeen: { joe: true, dell: true } }),
    ),
  );
  await page.request.post(`${origin}/api/test/seed`, {
    data: { namespace: "email-note-retention", viewer: "joe", reset: true },
  });
  await page.goto(`${origin}/deals?mode=live&deal=qa-deal-2`);
  const review = page.locator("#panelEmailFollowups");
  const edit = review.getByRole("button", { name: "Not now", exact: true });
  const note = review.getByLabel("Optional note");
  const text = "A synthetic follow-up note";
  await edit.click();
  await note.fill(text);

  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  await page.locator('.kanban-column [data-id="qa-deal-2"] .card-open').click();
  await edit.click();
  assert.equal(await note.inputValue(), text);
  await page.goto(`${origin}/deals?mode=live`);
  await page.goBack();
  await edit.click();
  assert.equal(await note.inputValue(), text);
  await page.reload();
  await edit.click();
  assert.equal(await note.inputValue(), text);

  await review.getByRole("button", { name: "Cancel", exact: true }).click();
  await edit.click();
  assert.equal(await note.inputValue(), "");
  await note.fill(text);
  await review.getByRole("button", { name: "Defer follow-up", exact: true }).click();
  await review
    .getByText(/Returns .*\d:\d\d [AP]M/)
    .first()
    .waitFor();
  assert.equal(await page.evaluate((value) => Object.values(localStorage).includes(value), text), false);
});
