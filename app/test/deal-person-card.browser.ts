import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";
import { contact, relationshipsAnswer } from "./fixtures/relationships.synthetic.ts";

test("a person under People with no relationship links opens in Referrals", async (t) => {
  const server = await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/engine/relationships/**", (route) =>
    route.fulfill(relationshipsAnswer(route.request().url()) ?? { status: 404 }),
  );
  await page.route(/\/(api\/system-work\/session|auth\/session)$/, (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } }),
  );
  await page.goto(`${server.url}/relationships?mode=live&node=party:${contact.id}`);
  await page.locator(`[data-record="party:${contact.id}"]`).filter({ hasText: contact.name }).waitFor();
  const opened = new URL(page.url()).searchParams;
  assert.deepEqual(
    ["node", "view", "context"].map((name) => opened.get(name)),
    [`party:${contact.id}`, "ref", "contact"],
  );
});
