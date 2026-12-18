import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import test, { after, before } from "node:test";
import { buildArtifact } from "../scripts/artifact.mjs";
import { installFixture, observe, opening } from "../scripts/prove-inbox-snooze-exact-preview.ts";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { record, required } from "./test-values.ts";

const renderedText = "innerText";

function untilOf(call: { args: unknown } | undefined) {
  const { args } = required(call);
  assert.ok(record(args));
  return args.until;
}

let out: string | undefined;
before(async () => {
  out = await temporaryDirectory("snooze-preview-");
  await buildArtifact({ root: process.cwd(), outDir: out });
});
after(async () => {
  if (out) await rm(out, { recursive: true, force: true });
});
async function open(
  t: TestContext,
  {
    width = 390,
    theme = "light",
    time = opening,
    uncertain = false,
    path = "/inbox",
    invalid = false,
  }: {
    width?: number;
    theme?: "light" | "dark";
    time?: string;
    uncertain?: boolean;
    path?: string;
    invalid?: boolean;
  } = {},
) {
  const server = await fixtureServer({ root: join(required(out), "site") });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    timezoneId: "Asia/Tokyo",
    colorScheme: theme,
  });
  await page.addInitScript(
    (theme) =>
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } })),
    theme,
  );
  const calls = await installFixture(page, { time, uncertain, invalid });
  await page.goto(`${server.origin}${path}?mode=live`);
  if (path === "/inbox" && !invalid) await page.getByRole("button", { name: "Snooze", exact: true }).waitFor();
  return { page, calls };
}
for (const width of [390, 1280])
  for (const theme of ["light", "dark"] as const)
    test(`fixed Central preview cancel focus ${width} ${theme}`, async (t) => {
      const { page, calls } = await open(t, { width, theme });
      await observe(page);
      assert.equal(calls.filter((call) => call.name === "snooze-home-inbox").length, 0);
    });
// Sunday 1:30 AM before fall-back and Sunday 1:30 AM before spring-forward: Tomorrow is Monday and Next week is the Monday after.
const expected: Record<string, string[]> = {
  [opening]: ["2026-11-02T14:00:00.000Z", "2026-11-09T14:00:00.000Z"],
  "2026-03-08T07:30:00.000Z": ["2026-03-09T13:00:00.000Z", "2026-03-16T13:00:00.000Z"],
};
for (const time of Object.keys(expected))
  test(`delayed click sends the 8:00 AM Central endpoint across DST ${time}`, async (t) => {
    const { page, calls } = await open(t, { time });
    await page.getByRole("button", { name: "Snooze", exact: true }).click();
    const endpoints = await page
      .getByRole("dialog", { name: "Snooze cards" })
      .locator("time")
      .evaluateAll((nodes: HTMLTimeElement[]) => nodes.map((node) => node.dateTime));
    assert.deepEqual(endpoints, expected[time]);
    assert.doesNotMatch(
      await page.getByRole("dialog", { name: "Snooze cards" })[renderedText](),
      /\b(CST|CDT|Central)\b/,
    );
    await page.clock.setFixedTime(new Date(Date.parse(time) + 30000));
    await page.getByRole("button", { name: /^Next week/ }).click();
    await page.getByRole("button", { name: "Undo", exact: true }).waitFor();
    assert.equal(untilOf(calls.find((call) => call.name === "snooze-home-inbox")), endpoints[1]);
  });
test("expired choice refuses, Escape restores focus and reopening renews choices", async (t) => {
  const { page, calls } = await open(t);
  const opener = page.getByRole("button", { name: "Snooze", exact: true });
  await opener.click();
  await page.clock.setFixedTime(new Date("2026-11-02T15:00:00.000Z"));
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByRole("dialog").getByRole("alert").waitFor();
  assert.equal(calls.filter((call) => call.name === "snooze-home-inbox").length, 0);
  await page.keyboard.press("Escape");
  assert.equal(await opener.evaluate((node) => node === document.activeElement), true);
  await opener.click();
  assert.equal(
    await page.getByRole("dialog", { name: "Snooze cards" }).locator("time").first().getAttribute("datetime"),
    "2026-11-03T14:00:00.000Z",
  );
});
test("uncertain retry retains the exact command and offline never replays", async (t) => {
  const { page, calls } = await open(t, { uncertain: true });
  await page.getByRole("button", { name: "Snooze", exact: true }).click();
  const until = await page
    .getByRole("dialog", { name: "Snooze cards" })
    .locator("time")
    .first()
    .getAttribute("datetime");
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByRole("button", { name: "Retry same request" }).click();
  await page.getByText("Result uncertain.", { exact: false }).first().waitFor();
  const writes = calls.filter((call) => call.name === "snooze-home-inbox");
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.equal(untilOf(writes[0]), until);
  await page.context().setOffline(true);
  await page.getByText("Offline ·", { exact: false }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Retry same request" }).isDisabled(), true);
  assert.equal(calls.filter((call) => call.name === "snooze-home-inbox").length, 2);
});
test("bulk and swipe entry freeze choices; refresh retains them; invalidation disposes dialog", async (t) => {
  const { page, calls } = await open(t);
  await page.getByRole("checkbox").first().check();
  await page.getByRole("button", { name: "Snooze selected" }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page
    .locator("[data-inbox-row]")
    .first()
    .evaluate((node) => {
      const touch = (x: number) => new Touch({ identifier: 1, target: node, clientX: x, clientY: 100 });
      node.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch(250)] }));
      node.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [touch(50)] }));
    });
  const before = await page.getByRole("dialog", { name: "Snooze cards" })[renderedText]();
  await page.clock.setFixedTime(new Date(Date.parse(opening) + 30000));
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  assert.equal(await page.getByRole("dialog", { name: "Snooze cards" })[renderedText](), before);
  await page.evaluate(() => dispatchEvent(new Event("doctorcre-session-invalidated")));
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(calls.filter((call) => call.name === "snooze-home-inbox").length, 0);
});

test("Home move sheet shows the fixed preview and restores focus to Snooze", async (t) => {
  const { page } = await open(t, { path: "/" });
  await page.locator(".home-move-row").first().click();
  const opener = page.getByRole("dialog").getByRole("button", { name: "Snooze", exact: true });
  await opener.click();
  const preview = page.getByRole("dialog", { name: "Snooze cards" });
  const choices = preview.locator("time");
  const endpoints = () => choices.evaluateAll((nodes: HTMLTimeElement[]) => nodes.map((node) => node.dateTime));
  assert.deepEqual(await endpoints(), expected[opening]);
  assert.deepEqual(await choices.allTextContents(), ["Mon, Nov 2", "Mon, Nov 9"]);
  await page.clock.setFixedTime(new Date(Date.parse(opening) + 30000));
  assert.deepEqual(await endpoints(), expected[opening]);
  await preview.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await opener.evaluate((node) => node === document.activeElement), true);
});
test("malformed v5 response is refused by the production parser", async (t) => {
  const { page, calls } = await open(t, { invalid: true });
  await page.getByRole("alert").filter({ hasText: "Inbox unavailable" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Snooze", exact: true }).count(), 0);
  assert.equal(calls.filter((call) => call.name === "snooze-home-inbox").length, 0);
});

test("offline selection sends nothing and session invalidation clears pending retry", async (t) => {
  const { page, calls } = await open(t);
  await page.getByRole("button", { name: "Snooze", exact: true }).click();
  await page.context().setOffline(true);
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByText("Offline. No change was sent.", { exact: false }).waitFor();
  assert.equal(calls.filter((call) => call.name === "snooze-home-inbox").length, 0);
  await page.evaluate(() => dispatchEvent(new Event("doctorcre-session-invalidated")));
  assert.equal(await page.getByRole("button", { name: "Retry same request" }).count(), 0);
});
