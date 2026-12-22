import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import test, { after, before } from "node:test";
import { expect } from "@playwright/test";
import axe from "axe-core";
import type { Route } from "playwright";
import type { HomeDeal } from "../../shared/deals.ts";
import { buildArtifact } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium, quietLiveSocket, returnToTab } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { homeReminder } from "./fixtures/home-reminder.ts";
import { required } from "./test-values.ts";

declare const window: Window & { axe: typeof axe };

let outDir: string;
before(async () => {
  outDir = await temporaryDirectory("doctorcre-inbox-");
  await buildArtifact({ root: process.cwd(), outDir });
});
after(async () => {
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

const actionIdFor = (key: string) =>
  key === "b"
    ? "00000000-0000-0000-0000-000000000003"
    : key === "working"
      ? "00000000-0000-0000-0000-000000000004"
      : key === "held"
        ? "00000000-0000-0000-0000-000000000005"
        : key === "done"
          ? "00000000-0000-0000-0000-000000000006"
          : "00000000-0000-0000-0000-000000000002";

const rowId = (key: string) => `next_action:${actionIdFor(key)}`;

type InboxRow = Omit<ReturnType<typeof baseRow>, "action_version"> & { action_version?: number | null | undefined };
const baseRow = (
  key: string,
  action_id = actionIdFor(key),
): {
  item_id: string;
  source_id: string | null;
  hold_until: string | null;
  snoozed_until: string | null;
  due_on: string | null;
  action_id: string | null;
  action_version?: number | null | undefined;
  deal_id: string | null;
  [key: string]: unknown;
} => ({
  waiting_version: 0,
  waiting_on: null,
  completed_at: null,
  item_id: `next_action:${action_id}`,
  source_type: "next_action",
  source_id: action_id,
  source_version: "7",
  source_state: "needs_attention",
  title: `Synthetic ${key}`,
  activity_at: "2026-10-30T12:00:00Z",
  hold_until: null,
  unseen: false,
  disposition: "inbox",
  snoozed_until: null,
  section: "inbox",
  base_version: "opaque:1",
  context_label: "Demo practice with a long owning deal name",
  due_on: "2026-11-05",
  open_url: "/deals?deal=00000000-0000-0000-0000-000000000001&focus=next-step",
  kind_label: "Task",
  merged_source_ids: [action_id],
  action_id,
  action_version: 7,
  deal_id: "00000000-0000-0000-0000-000000000001",
});
const row = (key: string, fields: Partial<InboxRow> = {}): InboxRow => ({
  ...baseRow(key, typeof fields.action_id === "string" ? fields.action_id : actionIdFor(key)),
  ...fields,
});

type OpenOptions = {
  refusal?: boolean;
  width?: number;
  theme?: string;
  card?: string;
  uncertain?: boolean;
  holdUntil?: string | null;
  clock?: boolean;
  extra?: InboxRow[];
  malformed?: boolean;
  intervening?: string | null;
  missingChangeId?: boolean;
  taskLost?: string | null;
  taskConflict?: boolean;
  blocked?: string;
};
type Call = {
  name: string;
  args: {
    idempotency_key: string;
    id?: string;
    item_id?: string;
    action?: string;
    base_version: number | string;
    until?: string;
    resolution?: string;
  };
};
async function open(
  t: TestContext,
  {
    refusal = false,
    width = 1440,
    theme = "light",
    card = "",
    uncertain = false,
    holdUntil = null,
    clock = false,
    extra = [],
    malformed = false,
    intervening = null,
    missingChangeId = false,
    taskLost = null,
    taskConflict = false,
    blocked = "",
  }: OpenOptions = {},
) {
  const server = await fixtureServer({ root: join(outDir, "site") });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: "America/Chicago" });
  page.setDefaultTimeout(10_000);
  if (clock) await page.clock.install({ time: new Date("2026-10-30T12:00:00Z") });
  await page.addInitScript(
    (theme) =>
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } })),
    theme,
  );
  const items = [
    row("a", { hold_until: holdUntil }),
    row("b", { source_state: "needs_attention", unseen: true }),
    row("working", { source_state: "working", section: "working" }),
    ...extra,
  ];
  if (malformed) delete required(items[0]).action_version;
  const taskReceipts = new Map<string, unknown>();
  const calls: Call[] = [];
  let writes = 0;
  let originalMarkReceipt: unknown;
  const watchRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/engine\/deals\/[^/]+\/watch\/?$/.test(path)) watchRequests.push(path);
  });
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-inbox" } }),
  );
  await page.route("**/mcp", async (route) => {
    const { name, arguments: args }: { name: string; arguments: Call["args"] } = route.request().postDataJSON().params;
    calls.push({ name, args });
    let payload: unknown;
    if (name === "read-home-inbox-v5")
      payload = refusal
        ? { ok: false, error: "read_limit_exceeded" }
        : {
            ok: true,
            schema_version: "home-inbox.v5",
            engine_marks: true,
            truncated: false,
            limit: 1000,
            items,
            working_collapsed: true,
          };
    else if (["end-engine-home-step", "reopen-engine-home-step"].includes(name)) {
      const prior = taskReceipts.get(args.idempotency_key);
      if (prior) payload = prior;
      else {
        const item = required(items.find((item) => item.action_id === args.id));
        if (taskConflict && name === "reopen-engine-home-step") item.action_version = (item.action_version ?? 0) + 2;
        if (item.action_version !== args.base_version) payload = { error: "version_conflict" };
        else {
          const done = name === "end-engine-home-step";
          const nextVersion = Number(args.base_version) + 1;
          Object.assign(item, {
            action_version: nextVersion,
            source_state: done ? "done" : "needs_attention",
            disposition: "inbox",
            section: done ? "done" : "inbox",
            base_version: `task:${nextVersion}`,
          });
          payload = {
            next_step_id: args.id,
            status: done ? "done" : "open",
            ...(!missingChangeId ? { change_id: nextVersion } : {}),
          };
          taskReceipts.set(args.idempotency_key, payload);
          if (taskLost === name) {
            taskLost = null;
            return route.abort();
          }
        }
      }
    } else if (name === "save-engine-home-mark") {
      writes++;
      if (uncertain && !intervening && writes === 1) return route.abort();
      if (originalMarkReceipt) {
        payload = originalMarkReceipt;
      } else {
        const item = required(items.find((item) => item.item_id === args.item_id));
        const previous = {
          disposition: item.disposition === "snoozed" ? "snoozed" : null,
          snoozed_until: item.snoozed_until,
        };
        const snoozed = args.action === "snooze";
        const base_version = `opaque:${writes + 1}`;
        Object.assign(item, {
          disposition: snoozed ? "snoozed" : "inbox",
          snoozed_until: snoozed ? (args.until ?? null) : null,
          section: snoozed ? "snoozed" : item.source_state === "working" ? "working" : "inbox",
          base_version,
        });
        payload = { ok: true, item_id: item.item_id, base_version, previous };
        if (intervening) {
          originalMarkReceipt = payload;
          Object.assign(item, {
            base_version: "later:3",
            ...(intervening === "snooze"
              ? { disposition: "snoozed", section: "snoozed", snoozed_until: "2099-01-01T00:00:00Z" }
              : {
                  title: "Edited elsewhere",
                  source_version: "2",
                  action_version: 8,
                  context_label: "New deal",
                  due_on: "2026-11-06",
                }),
          });
        }
      }
      if (uncertain && intervening && writes === 1) return route.abort();
    } else payload = { ok: true, items: [], counts: {}, suggestions: [], enabled: false };
    await route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(payload) }] } } });
  });
  if (blocked) await page.route(blocked, (route) => route.abort());
  await page.goto(`${server.origin}/inbox${card ? `/card/${encodeURIComponent(card)}` : ""}?mode=live`);
  return { page, calls, watchRequests };
}

test("The selected Working card opens in its shelf without an Unseen filter", async (t) => {
  const { page, calls } = await open(t, { card: rowId("working") });
  await page.getByRole("heading", { name: "Synthetic working", exact: true }).waitFor();
  assert.equal(await page.locator("details[open]").count(), 1);
  assert.equal(await page.locator("[data-inbox-row]").count(), 3);
  assert.equal(await page.getByText("Unseen", { exact: true }).count(), 0);
  assert.equal(calls.filter((call) => call.name === "read-home-inbox-v5").length, 1);
  assert.deepEqual(
    calls.filter((call) => ["read-home-agenda", "get-deal-room"].includes(call.name)),
    [],
    "The inbox reads no agenda and no per-card records",
  );
});

test("snooze and wake have reversible Undo, and focus returns to a reachable row", async (t) => {
  const { page } = await open(t);
  await page
    .locator(`[data-inbox-row="${rowId("a")}"]`)
    .getByRole("button", { name: "Snooze", exact: true })
    .click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page
    .locator(`[data-inbox-row="${rowId("a")}"]`)
    .getByRole("button", { name: "Snooze", exact: true })
    .waitFor();
  assert.equal(await page.locator("details[open]").count(), 0);
  await page.waitForFunction(() => document.activeElement?.closest("[data-inbox-row]") !== null);
});

test("a save is confirmed at the bottom with Undo, and the message leaves after about five seconds", async (t) => {
  const { page } = await open(t, { clock: true });
  await page
    .locator(`[data-inbox-row="${rowId("a")}"]`)
    .getByRole("button", { name: "Snooze", exact: true })
    .click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  const toast = page.getByRole("status").filter({ hasText: /Snoozed until \w{3}, \w{3} \d+: Synthetic a\./ });
  await toast.waitFor();
  const undo = toast.getByRole("button", { name: "Undo", exact: true });
  await page.clock.runFor(4_000);
  assert.equal(await undo.isVisible(), true, "Undo is still offered inside its window");
  await page.clock.runFor(1_001);
  await toast.waitFor({ state: "detached" });
  assert.equal(await page.getByRole("button", { name: /^Undo/ }).count(), 0);
});

test("a refusal that arrives during the Undo window stays after it", async (t) => {
  const { page } = await open(t, { taskConflict: true, clock: true });
  await page
    .locator(`[data-inbox-row="${rowId("b")}"]`)
    .getByRole("button", { name: "Snooze", exact: true })
    .click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).waitFor();
  await page
    .locator(`[data-inbox-row="${rowId("a")}"]`)
    .getByRole("button", { name: "Mark done", exact: true })
    .click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  const refusal = page.getByText(/This card changed\. Refreshing your inbox\. Your change was not saved\./);
  await refusal.waitFor();
  await page.clock.runFor(5_001);
  assert.equal(await refusal.isVisible(), true);
});

test("uncertain outcome never moves card; manual retry reuses exact request; offline sends nothing", async (t) => {
  const { page, calls } = await open(t, { uncertain: true });
  const snooze = page.locator(`[data-inbox-row="${rowId("a")}"]`).getByRole("button", { name: "Snooze", exact: true });
  await snooze.click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByRole("button", { name: "Retry same request" }).waitFor();
  assert.equal(await snooze.isVisible(), true);
  await page.getByRole("button", { name: "Retry same request" }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).waitFor();
  const writes = calls.filter((call) => call.name === "save-engine-home-mark");
  assert.deepEqual(writes[0], writes[1]);
  await page.context().setOffline(true);
  await page
    .locator(`[data-inbox-row="${rowId("b")}"]`)
    .getByRole("button", { name: "Snooze", exact: true })
    .click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByText("Offline.", { exact: false }).first().waitFor();
  assert.equal(calls.filter((call) => call.name === "save-engine-home-mark").length, 2);
});

test("read refusal shows error instead of empty", async (t) => {
  const { page } = await open(t, { refusal: true });
  await page.getByRole("alert").filter({ hasText: "Inbox unavailable" }).waitFor();
  assert.equal(await page.getByText("You’re all caught up.", { exact: true }).count(), 0);
});

for (const width of [390, 1280])
  for (const theme of ["light", "dark"])
    test(`inbox evidence ${width} ${theme}`, async (t) => {
      const { page } = await open(t, { width, theme });
      await page.locator(`[data-inbox-row="${rowId("a")}"]`).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await mkdir("test-artifacts/home-inbox", { recursive: true });
      await page.screenshot({ path: `test-artifacts/home-inbox/${width}-${theme}.png`, fullPage: true });
      await page.addScriptTag({ content: axe.source });
      const violations = await page.evaluate(
        async () =>
          (
            await window.axe.run(
              ((value) => {
                if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                return value;
              })(document.getElementById("homeRoot")),
              {
                runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
              },
            )
          ).violations,
      );
      assert.deepEqual(violations, []);
    });

test("keyboard movement and phone swipes act on the selected card; wake has Undo", async (t) => {
  const { page } = await open(t, { width: 390 });
  const first = page.locator(`[data-inbox-row="${rowId("a")}"] h3 a`);
  await first.focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(
    await page.locator(`[data-inbox-row="${rowId("b")}"] h3 a`).evaluate((node) => node === document.activeElement),
    true,
  );
  await page.locator(`[data-inbox-row="${rowId("a")}"]`).evaluate((node) => {
    const touch = (x: number) => new Touch({ identifier: 1, target: node, clientX: x, clientY: 100 });
    node.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch(220)] }));
    node.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [touch(100)] }));
  });
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).waitFor();
  await page.getByText("Snoozed", { exact: true }).click();
  await page
    .locator(`[data-inbox-row="${rowId("a")}"]`)
    .getByRole("button", { name: "Wake", exact: true })
    .click();
  await page.locator(`section[aria-label="Inbox"] [data-inbox-row="${rowId("a")}"]`).waitFor();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.locator(`details [data-inbox-row="${rowId("a")}"]`).waitFor();
});

test("date-only task holds keep the recorded day in the partner timezone", async (t) => {
  const { page } = await open(t, { holdUntil: "2026-10-30" });
  const card = page.locator(`[data-inbox-row="${rowId("a")}"]`);
  await card.waitFor();
  assert.match(required(await card.textContent()), /On hold until Oct 30, 2026/);
});

test("a command receipt does not make an old inbox snapshot look fresh", async (t) => {
  const { page } = await open(t, { clock: true });
  await page.locator(`[data-inbox-row="${rowId("a")}"]`).waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(91_000);
  await page.getByText("Snapshot may be stale", { exact: false }).waitFor();
  await page
    .locator(`[data-inbox-row="${rowId("a")}"]`)
    .getByRole("button", { name: "Snooze", exact: true })
    .click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByText(/Snoozed until .*: Synthetic a\./).waitFor();
  assert.match(required(await page.locator(".inbox-health").textContent()), /Snapshot may be stale/);
});

test("opening a card preserves its section, count and keyboard focus", async (t) => {
  const noteId = "notification:00000000-0000-0000-0000-000000000010";
  const { page } = await open(t, {
    extra: [
      row("note", {
        item_id: noteId,
        source_type: "notification",
        source_id: "00000000-0000-0000-0000-000000000010",
        kind_label: "Update",
        action_id: null,
        action_version: null,
        deal_id: null,
        open_url: null,
      }),
    ],
  });
  const section = page.locator('section[aria-label="Inbox"]');
  const link = section.locator(`[data-inbox-row="${noteId}"] h3 a`);
  const heading = page.getByRole("heading", { name: /^Needs your attention/ });
  await link.focus();
  const count = await heading.textContent();
  await page.keyboard.press("Enter");
  const details = section.getByRole("region", { name: "Details for Synthetic note", exact: true });
  await details.getByRole("button", { name: "Close", exact: true }).click();
  assert.equal(await section.locator(`[data-inbox-row="${noteId}"]`).count(), 1);
  assert.equal(await heading.textContent(), count);
  assert.equal(await link.evaluate((node) => node === document.activeElement), true);
});

for (const width of [390, 1280])
  for (const theme of ["light", "dark"])
    test(`v5 context and selected shelves ${width} ${theme}`, async (t) => {
      const title = "Review the full task instructions and preserve this long title when opened. ".repeat(9);
      const heldId = "capture_post_call_action:00000000-0000-0000-0000-000000000005";
      const loopId = "notification:00000000-0000-0000-0000-000000000007";
      const { page } = await open(t, {
        width,
        theme,
        extra: [
          row("held", {
            item_id: heldId,
            source_type: "capture_post_call_action",
            title,
            section: "held",
            hold_until: "2099-01-01",
          }),
          row("done", { source_state: "done", section: "done" }),
          row("loop", {
            item_id: loopId,
            source_type: "notification",
            source_id: "00000000-0000-0000-0000-000000000007",
            kind_label: "Update",
            action_id: null,
            action_version: null,
            deal_id: null,
            context_label: "Demo loop context",
            open_url: "/unsupported-page",
          }),
        ],
      });
      await page.getByText("Held", { exact: true }).click();
      const held = page.locator(`[data-inbox-row="${heldId}"]`);
      const link = held.locator("h3 a");
      await link.focus();
      await page.keyboard.press("Enter");
      const details = held.getByRole("region", { name: /^Details for / });
      await details.waitFor();
      assert.equal(await held.locator("h3").evaluate((node) => node.scrollHeight <= node.clientHeight), true);
      assert.match(required(await held.textContent()), /Demo practice.*Due Nov 5, 2026/s);
      assert.match(required(await page.locator(`[data-inbox-row="${loopId}"]`).textContent()), /Demo loop context/);
      await details.getByRole("button", { name: "Close", exact: true }).click();
      await page.locator(`[data-inbox-row="${loopId}"] h3 a`).click();
      assert.equal(await page.locator(`[data-inbox-row="${loopId}"] .inbox-source`).count(), 0);
      await page.getByText("Done", { exact: true }).first().click();
      assert.equal(await page.locator(`[data-inbox-row="${rowId("done")}"]`).isVisible(), true);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: `test-artifacts/home-inbox/context-${width}-${theme}.png`, fullPage: true });
      await page.evaluate(() => dispatchEvent(new Event("doctorcre-session-invalidated")));
      await page.waitForFunction(() => document.querySelector("[data-inbox-row]") === null);
    });

test("missing completion identity shows an error instead of actionable cards", async (t) => {
  const { page, calls } = await open(t, { malformed: true });
  await page.getByRole("alert").filter({ hasText: "completion identity" }).waitFor();
  assert.equal(await page.locator("[data-inbox-row]").count(), 0);
  assert.equal(
    calls.some((call) => call.name === "save-engine-home-mark"),
    false,
  );
});

for (const intervening of ["snooze", "source edit"])
  for (const uncertain of [false, true])
    test(`newer ${intervening} is visible without stale Undo${uncertain ? " after retry" : ""}`, async (t) => {
      const { page, calls } = await open(t, { intervening, uncertain, card: rowId("a"), width: 390 });
      await page
        .locator(`[data-inbox-row="${rowId("a")}"]`)
        .getByRole("button", { name: "Snooze", exact: true })
        .click();
      await page.getByRole("button", { name: /^Tomorrow/ }).click();
      if (uncertain) {
        await page.getByRole("button", { name: "Retry same request" }).click();
      }
      await page.getByText(/changed again.*latest state/i).waitFor();
      assert.equal(await page.getByRole("button", { name: /^Undo/ }).count(), 0);
      assert.equal(await page.getByRole("button", { name: "Retry same request" }).count(), 0);
      const card = page.locator(`[data-inbox-row="${rowId("a")}"]`);
      assert.equal(await card.isVisible(), true);
      if (intervening === "snooze") {
        assert.match(required(await card.textContent()), /Snoozed until/);
        assert.equal(await card.locator("xpath=..").getAttribute("class"), "inbox-shelf");
      } else {
        assert.match(required(await card.textContent()), /Edited elsewhere.*New deal.*Due Nov 6, 2026/s);
      }
      if (uncertain) {
        const writes = calls.filter((call) => call.name === "save-engine-home-mark");
        assert.deepEqual(writes[0], writes[1]);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });

for (const width of [390, 1280])
  for (const theme of ["light", "dark"])
    test(`Mark done receipt and exact Undo ${width} ${theme}`, async (t) => {
      const { page, calls } = await open(t, { width, theme });
      const a = page.locator(`[data-inbox-row="${rowId("a")}"]`);
      await a.getByRole("button", { name: "Mark done", exact: true }).focus();
      await page.keyboard.press("Enter");
      await page.getByText("Marked done: Synthetic a.", { exact: false }).waitFor();
      await page.waitForFunction(
        (nextId) => document.activeElement?.closest<HTMLElement>("[data-inbox-row]")?.dataset.inboxRow === nextId,
        rowId("b"),
      );
      assert.equal(
        await page
          .locator(`[data-inbox-row="${rowId("working")}"]`)
          .getByRole("button", { name: "Mark done", exact: true })
          .count(),
        0,
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: `test-artifacts/home-inbox/complete-${width}-${theme}.png`, fullPage: true });
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await page.getByText("Undone.", { exact: false }).waitFor();
      await a.getByRole("button", { name: "Mark done", exact: true }).waitFor();
      await page.waitForFunction(
        (id) => document.activeElement?.closest<HTMLElement>("[data-inbox-row]")?.dataset.inboxRow === id,
        rowId("a"),
      );
      const inverse = calls.find((call) => call.name === "reopen-engine-home-step");
      assert.equal(required(inverse).args.base_version, 8);
      assert.equal(required(inverse).args.id, actionIdFor("a"));
    });

for (const taskLost of ["end-engine-home-step", "reopen-engine-home-step"])
  test(`lost ${taskLost} response retries the frozen request`, async (t) => {
    const { page, calls } = await open(t, { taskLost });
    await page
      .locator(`[data-inbox-row="${rowId("a")}"]`)
      .getByRole("button", { name: "Mark done", exact: true })
      .click();
    if (taskLost === "reopen-engine-home-step") await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByRole("button", { name: "Retry same request" }).click();
    await page
      .getByText(taskLost === "end-engine-home-step" ? "Marked done: Synthetic a." : "Undone.", { exact: false })
      .waitFor();
    const attempts = calls.filter((call) => call.name === taskLost);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0], attempts[1]);
  });

test("a newer task version refuses Undo without overwriting", async (t) => {
  const { page, calls } = await open(t, { taskConflict: true });
  await page
    .locator(`[data-inbox-row="${rowId("a")}"]`)
    .getByRole("button", { name: "Mark done", exact: true })
    .click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByText(/This card changed\. Refreshing your inbox\. Your change was not saved\./).waitFor();
  assert.equal(calls.filter((call) => call.name === "reopen-engine-home-step").length, 1);
  assert.equal(await page.getByRole("button", { name: "Retry same request" }).count(), 0);
});

test("an unconfirmed completion receipt stays uncertain and retries without Undo", async (t) => {
  const { page, calls } = await open(t, { missingChangeId: true });
  await page
    .locator(`[data-inbox-row="${rowId("a")}"]`)
    .getByRole("button", { name: "Mark done", exact: true })
    .click();
  await page.getByText(/Result uncertain.*Task change could not be confirmed/).waitFor();
  assert.equal(await page.locator(`[data-inbox-row="${rowId("a")}"]`).count(), 1);
  const reads = calls.filter((call) => call.name === "read-home-inbox-v5").length;
  await page.getByRole("button", { name: "Retry same request", exact: true }).click();
  await page.getByRole("button", { name: "Retry same request", exact: true }).waitFor({ state: "visible" });
  await page.getByText(/Result uncertain.*Task change could not be confirmed/).waitFor();
  const writes = calls.filter((call) => call.name === "end-engine-home-step");
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
  assert.equal(calls.filter((call) => call.name === "read-home-inbox-v5").length, reads);
  assert.doesNotMatch(required(await page.locator(".inbox-notice").textContent()), /Marked done|Undone/);
  assert.doesNotMatch(required(await page.locator(".inbox-notice").textContent()), /You can undo/);
  assert.equal(await page.getByRole("button", { name: "Undo", exact: true }).count(), 0);
  assert.equal(
    calls.some((call) => call.name === "reopen-engine-home-step"),
    false,
  );
});

test("a newer save takes over the Undo and refresh cannot invent one", async (t) => {
  const { page, calls } = await open(t);
  for (const key of ["a", "b"]) {
    await page
      .locator(`[data-inbox-row="${rowId(key)}"]`)
      .getByRole("button", { name: "Mark done", exact: true })
      .click();
    await page.locator(".toast").getByText(`Marked done: Synthetic ${key}.`).waitFor();
  }
  assert.equal(await page.getByRole("button", { name: /^Undo/ }).count(), 1, "one confirmation, one Undo");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByText("Undone.", { exact: false }).waitFor();
  assert.deepEqual(
    calls.filter((call) => call.name === "reopen-engine-home-step").map((call) => call.args.id),
    [actionIdFor("b")],
  );
  await page.reload();
  await page.locator(`[data-inbox-row="${rowId("b")}"]`).waitFor();
  assert.equal(await page.getByRole("button", { name: /^Undo/ }).count(), 0);
});

test("snooze Cancel restores its opener and Working cannot be hidden or completed", async (t) => {
  const { page, calls } = await open(t, { card: rowId("working") });
  const working = page.locator(`[data-inbox-row="${rowId("working")}"]`);
  assert.equal(await working.getByRole("button", { name: /Mark done|Hide from inbox|Snooze/ }).count(), 0);
  assert.equal(await working.getByRole("checkbox").count(), 0);
  const opener = page.locator(`[data-inbox-row="${rowId("a")}"]`).getByRole("button", { name: "Snooze", exact: true });
  await opener.click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await opener.evaluate((node) => node === document.activeElement), true);
  assert.equal(
    calls.some((call) => call.name === "end-engine-home-step" || call.name === "save-engine-home-mark"),
    false,
  );
});

test("offline before Mark done Undo retains the frozen inverse through a lost response", async (t) => {
  const { page, calls } = await open(t, { taskLost: "reopen-engine-home-step" });
  await page
    .locator(`[data-inbox-row="${rowId("a")}"]`)
    .getByRole("button", { name: "Mark done", exact: true })
    .click();
  await page.getByRole("button", { name: "Undo", exact: true }).waitFor();
  await page.context().setOffline(true);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByText("Offline. No change was sent.", { exact: false }).waitFor();
  assert.equal(calls.filter((call) => call.name === "reopen-engine-home-step").length, 0);
  await page.context().setOffline(false);
  const retry = page.getByRole("button", { name: "Retry same request" });
  await retry.waitFor();
  await page.waitForFunction(
    () => ![...document.querySelectorAll("button")].find((node) => node.textContent === "Retry same request")?.disabled,
  );
  assert.equal(
    calls.filter((call) => call.name === "reopen-engine-home-step").length,
    0,
    "reconnect does not replay without a gesture",
  );
  await retry.click();
  await page.getByText("Result uncertain.", { exact: false }).waitFor();
  await retry.click();
  await page.getByText("Undone.", { exact: false }).waitFor();
  const attempts = calls.filter((call) => call.name === "reopen-engine-home-step");
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(required(attempts[0]).args.base_version, 8);
  await page.waitForFunction(
    (id) => document.activeElement?.closest<HTMLElement>("[data-inbox-row]")?.dataset.inboxRow === id,
    rowId("a"),
  );
});

for (const target of [10, 13])
  test(`scrolled completion of extra${target} keeps receipt and Undo clear of mobile chrome`, async (t) => {
    const extraIds = Array.from(
      { length: 14 },
      (_, i) => `00000000-0000-0000-0000-${String(100 + i).padStart(12, "0")}`,
    );
    const extra = extraIds.map((action_id, i) => row(`extra${i}`, { action_id }));
    const { page } = await open(t, { width: 390, extra });
    await page
      .locator(`[data-inbox-row="next_action:${required(extraIds[target])}"]`)
      .getByRole("button", { name: "Mark done", exact: true })
      .click();
    await page.getByText(`Marked done: Synthetic extra${target}.`, { exact: false }).waitFor();
    await page.waitForFunction(
      (id) => document.activeElement?.closest<HTMLElement>("[data-inbox-row]")?.dataset.inboxRow === id,
      `next_action:${required(extraIds[target === 10 ? 11 : 12])}`,
    );
    const notice = await page.locator(".toast").boundingBox();
    const undo = await page.getByRole("button", { name: "Undo", exact: true }).boundingBox();
    const safe = await page.evaluate(() => ({
      top: Math.max(0, document.querySelector(".app-layout-tabbar")?.getBoundingClientRect().bottom || 0),
      bottom: Math.min(
        innerHeight,
        ...[...document.querySelectorAll(".app-shell-header")]
          .map((node) => node.getBoundingClientRect())
          .filter((box) => box.height && box.top > innerHeight / 2)
          .map((box) => box.top),
      ),
    }));
    assert.ok(
      required(notice).y >= safe.top && required(notice).y + required(notice).height <= safe.bottom,
      "named receipt clears fixed mobile chrome",
    );
    assert.ok(
      required(undo).y >= safe.top && required(undo).y + required(undo).height <= safe.bottom,
      "Undo clears fixed mobile chrome",
    );
    const focused = await page.locator("[data-inbox-row] h3 a:focus").boundingBox();
    assert.ok(
      required(focused).y >= required(notice).y + required(notice).height ||
        required(focused).y + required(focused).height <= required(notice).y,
      "receipt does not cover the focused neighbour",
    );
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  });

test("collapsed Working and Done shelves do not intercept previous-card focus", async (t) => {
  const { page } = await open(t);
  await page
    .locator(`[data-inbox-row="${rowId("b")}"]`)
    .getByRole("button", { name: "Mark done", exact: true })
    .click();
  await page.getByText("Marked done: Synthetic b.", { exact: false }).waitFor();
  await page.waitForFunction(
    (id) => document.activeElement?.closest<HTMLElement>("[data-inbox-row]")?.dataset.inboxRow === id,
    rowId("a"),
  );
  assert.equal(await page.locator("details[open]").count(), 0);
});

test("collapsed nonempty shelves do not intercept empty-list Refresh focus", async (t) => {
  const { page } = await open(t);
  await page
    .locator(`[data-inbox-row="${rowId("a")}"]`)
    .getByRole("button", { name: "Mark done", exact: true })
    .click();
  await page.getByText("Marked done: Synthetic a.", { exact: false }).waitFor();
  await page
    .locator(`[data-inbox-row="${rowId("b")}"]`)
    .getByRole("button", { name: "Mark done", exact: true })
    .click();
  await page.getByText("Marked done: Synthetic b.", { exact: false }).waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === "Refresh inbox");
  assert.equal(await page.locator("details[open]").count(), 0);
});

test("snoozing a lease update keeps its saved link without requesting watch settings", async (t) => {
  const lease = "a593ce5f-a245-432b-a829-329a7a461a34";
  const leaseId = "notification:lease-alert";
  const notification = row("lease-alert", {
    item_id: leaseId,
    source_type: "notification",
    source_id: lease,
    kind_label: "Update",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: `/leases?lease=${lease}`,
  });
  const { page, calls, watchRequests } = await open(t, { card: leaseId, extra: [notification] });
  const card = page.locator(`[data-inbox-row="${leaseId}"]`);
  assert.equal(await card.locator(".inbox-source").getAttribute("href"), `/leases?lease=${lease}`);
  assert.equal(await card.getByText("Lease watch settings", { exact: true }).count(), 0);
  await card.getByRole("button", { name: "Snooze", exact: true }).click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.locator(".toast").getByText("Undone.").waitFor();
  assert.deepEqual(watchRequests, []);
  assert.equal(
    calls.some((call) => /subject-watch|watch-subject/.test(call.name)),
    false,
  );
  assert.equal(await card.locator(".inbox-source").getAttribute("href"), `/leases?lease=${lease}`);
});

for (const destination of [
  "/leases",
  "/leases?lease=demo",
  "/leases?lease=a593ce5f-a245-432b-a829-329a7a461a34&lease=a593ce5f-a245-432b-a829-329a7a461a34",
  "//foreign.example/leases?lease=a593ce5f-a245-432b-a829-329a7a461a34",
])
  test(`lease card refuses ambiguous or foreign destination ${destination}`, async (t) => {
    const invalidId = "notification:invalid-lease";
    const { page } = await open(t, {
      card: invalidId,
      extra: [
        row("invalid-lease", {
          item_id: invalidId,
          source_type: "notification",
          source_id: "00000000-0000-0000-0000-000000000009",
          kind_label: "Update",
          action_id: null,
          action_version: null,
          deal_id: null,
          open_url: destination,
        }),
      ],
    });
    const card = page.locator(`[data-inbox-row="${invalidId}"]`);
    await card.getByText("This link can't be opened here.", { exact: true }).waitFor();
    assert.equal(await card.locator(".inbox-source").count(), 0);
  });

for (const width of [390, 1440])
  test(`Engine Home shows late work, removes Hide, and drops work with a reason at ${width}`, async (t) => {
    const server = await fixtureServer({ root: join(outDir, "site") });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: "America/Chicago" });
    await quietLiveSocket(page);
    page.setDefaultTimeout(7000);
    await page.clock.setFixedTime(new Date("2026-11-19T18:00:00Z"));
    await page.addInitScript(() =>
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
    );
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    const id = "00000000-0000-0000-0000-000000000001";
    const step = {
      ...homeReminder,
      item_id: `next_action:${id}`,
      card_id: `next_action:${id}`,
      source_id: id,
      action_id: id,
      source_version: "7",
      action_version: 7,
      merged_source_ids: [id],
      title: "Send sample terms",
      due_on: "2026-11-16",
      days_late: 3,
      late_label: "3 days late",
      base_version: "7:0:inbox",
    };
    const feedbackId = "00000000-0000-4000-8000-000000000002";
    const feedback = {
      ...step,
      item_id: `notification:${feedbackId}`,
      card_id: `notification:${feedbackId}`,
      source_id: feedbackId,
      merged_source_ids: [feedbackId],
      source_type: "notification",
      kind: "tour_feedback",
      kind_label: "Tour feedback",
      title: "Example Dental commented on a tour",
      due_on: null,
      days_late: null,
      late_label: null,
      deal_id: null,
      action_id: null,
      action_version: null,
      base_version: "1:0:inbox",
      open_url: null,
      primary_action: "Open",
    };
    await page.addInitScript(() => {
      const url = new URL(location.href);
      if (!url.searchParams.has("card")) return;
      url.searchParams.set("mode", "live");
      history.replaceState(null, "", url);
    });
    await page.route("**/api/engine/home/today", (route) =>
      route.fulfill({
        json: {
          ok: true,
          schema_version: "home-today.v1",
          viewer: "joe",
          today: "2026-11-19",
          meetings: { state: "empty", items: [] },
        },
      }),
    );
    let stepOpen = true;
    const attendeeSteps: Record<string, unknown>[] = [];
    const writes: { name: string; args: Record<string, unknown> }[] = [];
    const dropReadback = Promise.withResolvers<void>();
    t.after(() => dropReadback.resolve());
    await page.route("**/mcp", (route) => {
      const { name, arguments: args } = route.request().postDataJSON().params;
      let payload: Record<string, unknown> = { items: [] };
      if (name === "read-home-inbox-v5")
        payload = {
          ok: true,
          schema_version: "home-inbox.v5",
          engine_marks: true,
          working_collapsed: true,
          truncated: false,
          limit: 1000,
          items: [...(stepOpen ? [step] : []), feedback, ...attendeeSteps],
        };
      if (name === "end-engine-home-step") {
        writes.push({ name, args });
        stepOpen = false;
        payload = { next_step_id: id, status: "cancelled", change_id: 8 };
      }
      return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(payload) }] } } });
    });
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", async (route) => {
      const reminders = [...(stepOpen ? [step] : []), ...attendeeSteps];
      if (!stepOpen) await dropReadback.promise;
      return route.fulfill({
        json: {
          ok: true,
          schema_version: "home-inbox.v6",
          home_mark_drop: true,
          reminders: { count: reminders.length, items: reminders },
          inbox: { count: 1, items: [feedback] },
          waiting: { count: 0, items: [] },
        },
      });
    });
    await page.clock.install({ time: new Date("2026-11-19T16:00:00Z") });
    await page.goto(`${server.origin}/?mode=live`);
    const late = page.getByRole("region", { name: "Your Moves", exact: true });
    const lateStep = late.locator("[data-inbox-row]").filter({ hasText: step.title });
    await lateStep.getByText("3 days late", { exact: false }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Hidden from inbox", exact: true }).count(), 0);
    assert.equal(await lateStep.getByRole("button", { name: step.title }).count(), 1);
    const phone = width < 760;
    const select = async (title: string) => {
      await late.locator(".home-move-row", { hasText: title }).click();
      return phone
        ? page.getByRole("dialog", { name: title, exact: true })
        : page.getByRole("region", { name: "Selected move", exact: true });
    };
    const tour = await select(feedback.title);
    assert.equal(await tour.getByRole("button", { name: "Drop card", exact: true }).count(), 0);
    assert.equal(await tour.getByRole("button", { name: "Done", exact: true }).count(), 0);
    if (phone) await page.keyboard.press("Escape");
    const pane = await select(step.title);
    assert.equal(await page.getByRole("button", { name: "Hide from inbox", exact: true }).count(), 0);
    assert.equal(await pane.getByRole("button", { name: "Mark done", exact: true }).count(), 1);
    assert.equal(await page.getByRole("checkbox").count(), 0);
    const drop = pane.getByRole("button", { name: "Drop card", exact: true });
    const other = pane.getByRole("button", { name: "Other…", exact: true });
    const reason = pane.getByLabel("Reason for dropping");
    await other.click();
    await reason.press("Escape");
    await reason.waitFor({ state: "detached" });
    assert.equal(await other.evaluate((button) => button === document.activeElement), true);
    assert.equal(await page.getByRole("dialog", { name: "Drop with a reason" }).count(), 0);
    assert.equal(writes.length, 0);
    await other.click();
    await reason.fill("  Work moved to a different site.  ");
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/mcp" &&
        response.request().postDataJSON()?.params?.name === "end-engine-home-step",
      { timeout: 7000 },
    );
    await drop.click();
    await saved;
    await lateStep.waitFor({ state: "detached" });
    assert.equal(writes[0]?.args.resolution, "cancelled");
    assert.equal(writes[0]?.args.reason, "Work moved to a different site.");
    assert.equal(await page.getByRole("button", { name: "Undo", exact: true }).count(), 0);
    const otherMove = late.getByRole("button", { name: feedback.title });
    await expect(otherMove).toBeDisabled();
    dropReadback.resolve();
    await expect(otherMove).toBeEnabled();

    const names = ["Dana Example", "Lee Example", "Morgan Example", "Taylor Example"];
    attendeeSteps.push(
      ...names.map((name, index) => {
        const id = `00000000-0000-4000-8000-00000000001${index}`;
        return {
          ...step,
          item_id: `next_action:${id}`,
          card_id: `next_action:${id}`,
          source_id: id,
          action_id: id,
          merged_source_ids: [id],
          title: "Review the site plan",
          context_label: name,
          section: "inbox",
          disposition: "inbox",
          deal_id: null,
          due_on: null,
          days_late: null,
          late_label: null,
          open_url: `/relationships?node=party:${id}`,
        };
      }),
    );
    await page.clock.fastForward(1000);
    await returnToTab(page);
    for (const name of names) {
      const card = late.locator("[data-inbox-row]").filter({ hasText: name });
      await card.locator(".v2-row-title", { hasText: "Review the site plan" }).waitFor();
      await card.getByText(name, { exact: false }).waitFor();
    }
    assert.equal(await late.getByRole("region", { name: "Late", exact: true }).count(), 0);
  });

async function meetingAnswerFixture(t: TestContext) {
  const server = await fixtureServer({ root: join(outDir, "site") });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  const deal: HomeDeal = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Example Dental",
    owner: "joe",
    phase: null,
    next: null,
    last: null,
  };
  const reviews = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"].map((key, index) => ({
    key,
    title: `Example meeting ${index + 1}`,
    state: "needs_review",
    prompt: "Confirm whether this meeting happened.",
    start: "2026-11-19T13:00:00Z",
    end: "2026-11-19T14:00:00Z",
  }));
  const data: { deals: HomeDeal[] | null; loseLog: boolean } = { deals: [deal], loseLog: false };
  const receipts = new Map<
      unknown,
      { action: string; args: Record<string, unknown>; receipt: Record<string, unknown> }
    >(),
    attempts: { action: string; key: string | undefined; args: Record<string, unknown> }[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        viewer: "joe",
        today: "2026-11-19",
        meetings: {
          state: "empty",
          reason: null,
          observed_at: "2026-11-19T15:00:00Z",
          notes: [],
          items: [],
          follow_up_reviews: reviews,
        },
        reminders: { state: "empty", reason: null, late: [], upcoming: [] },
      },
    }),
  );
  await page.route("**/api/engine/deals/home-context", (route) => route.fulfill({ json: { deals: data.deals } }));
  await page.route("**/mcp", (route) =>
    route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify({ items: [] }) }] } } }),
  );
  await page.route("**/api/engine/calendar/agenda", (route) =>
    route.fulfill({ json: { confirmed: [], dismissed: [] } }),
  );
  async function save(route: Route, action: string, key: string | undefined) {
    const args = route.request().postDataJSON();
    attempts.push({ action, key, args });
    const prior = receipts.get(args.idempotency_key);
    const status = action === "log" ? 201 : 200;
    if (prior)
      return prior.action === action && JSON.stringify(prior.args) === JSON.stringify(args)
        ? route.fulfill({ status, json: { ...prior.receipt, replayed: true } })
        : route.fulfill({ status: 409, json: { error: "key_reuse" } });
    const receipt =
      action === "log"
        ? { activity_id: deal.id, existing: false, about: args.about }
        : { key, dismissed_at: "2026-11-19T15:00:00Z" };
    receipts.set(args.idempotency_key, { action, args, receipt });
    if (action === "log" && data.loseLog) return route.abort();
    return route.fulfill({ status, json: receipt });
  }
  await page.route("**/api/engine/activities", (route) =>
    save(route, "log", route.request().postDataJSON().calendar_review_key),
  );
  await page.route("**/api/engine/calendar/reviews/*/dismissal", (route) =>
    save(route, "dismiss", new URL(route.request().url()).pathname.split("/").at(-2) ?? ""),
  );
  await page.goto(`${server.origin}/?mode=live`);
  await page.locator("#homeRoot[data-home-ready]").waitFor();
  const moves = page.getByRole("region", { name: "Your Moves", exact: true });
  const notice = page.locator(".inbox-notice");
  const question = (index: number) =>
    page
      .getByRole("region", { name: "Selected move", exact: true })
      .locator(`[data-review="${required(reviews[index]).key}"]`);
  const openReview = async (index: number) => {
    await moves.locator(".home-move-row", { hasText: `Review ${required(reviews[index]).title}` }).click();
    const review = question(index).locator("[data-review-open]");
    if ((await review.getAttribute("aria-expanded")) !== "true") await review.click();
  };
  const log = async (index: number) => {
    await openReview(index);
    await question(index).getByLabel("Deal").selectOption(deal.id);
    await question(index).getByRole("button", { name: "It happened" }).click();
  };
  const dismiss = async (index: number) => {
    await openReview(index);
    await question(index).getByRole("button", { name: "Dismiss", exact: true }).click();
  };
  return {
    page,
    data,
    reviews,
    receipts,
    attempts,
    notice,
    question,
    openReview,
    log,
    dismiss,
    refresh: () => page.getByRole("button", { name: "Refresh Home", exact: true }).click(),
  };
}

test("stale meeting answers show the stored decision after the agenda rolls over", async (t) => {
  const { page, notice, log, dismiss, receipts } = await meetingAnswerFixture(t);
  await log(0);
  await notice.getByText("Meeting logged on Example Dental.", { exact: true }).waitFor();
  await dismiss(1);
  await notice.getByText("Meeting dismissed.", { exact: true }).waitFor();
  await page.reload();
  await dismiss(0);
  await notice.getByText("Meeting already logged.", { exact: true }).waitFor();
  await log(1);
  await notice.getByText("Meeting already dismissed.", { exact: true }).waitFor();
  assert.deepEqual(
    [...receipts.values()].map((row) => row.action),
    ["log", "dismiss"],
  );
});

test("an unconfirmed meeting log replays the original request after the title and deal list change", async (t) => {
  const { data, reviews, attempts, question, notice, log, refresh } = await meetingAnswerFixture(t);
  data.loseLog = true;
  await log(0);
  const check = question(0).getByRole("button", { name: "Check meeting log" });
  await check.waitFor();
  required(reviews[0]).title = "Rescheduled example meeting";
  data.deals = [];
  await refresh();
  await question(0)
    .getByRole("button", { name: `Confirm ${required(reviews[0]).title}`, exact: true })
    .waitFor();
  await expect(question(0).getByLabel("Deal")).toHaveCount(0);
  await check.click();
  await notice.getByText("Meeting already logged.", { exact: true }).waitFor();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
});

test("malformed meeting deal results report a load failure and Refresh Home recovers", async (t) => {
  const { data, question, openReview, refresh } = await meetingAnswerFixture(t);
  await openReview(0);
  await question(0).getByLabel("Deal").waitFor();
  data.deals = null;
  await refresh();
  await question(0).getByText("Couldn’t load deals.", { exact: true }).waitFor();
  assert.equal(await question(0).getByText("No open deals", { exact: false }).count(), 0);
  data.deals = [];
  await refresh();
  await question(0).getByText("No open deals to log this meeting on.", { exact: true }).waitFor();
});
