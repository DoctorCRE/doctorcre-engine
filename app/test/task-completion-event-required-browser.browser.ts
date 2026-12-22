import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.ts";
import type { InboxClient } from "../src/ui/home/inbox.tsx";
import { record, required } from "./test-values.ts";

type Write = { name: string; args: unknown };
type HomeModule = { mountInbox(host: HTMLElement, client: InboxClient): unknown };
declare const window: Window & typeof globalThis & { writes: Write[] };

const bundles = await Promise.all(
  ["home/home.tsx", "home/inbox.tsx"].map(async (name) => {
    const result = await build({
      entryPoints: [`src/ui/${name}`],
      bundle: true,
      write: false,
      format: "esm",
      define: { "process.env.NODE_ENV": '"production"' },
    });
    return required(result.outputFiles[0]).text;
  }),
);
for (const width of [390, 1440])
  test(`public Home mount retains missing-event recovery and exact Undo at ${width}`, async (t) => {
    const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill(
        path === "/home.js" || path === "/client.js"
          ? { contentType: "text/javascript", body: required(bundles[path === "/home.js" ? 0 : 1]) }
          : { contentType: "text/html", body: '<!doctype html><main id="root"></main>' },
      );
    });
    await page.goto("http://localhost/inbox");
    await page.evaluate(
      async (paths) => {
        const { mountInbox }: HomeModule = await import(paths.home);
        const { createInboxClient }: typeof import("../src/ui/home/inbox.tsx") = await import(paths.client);
        const action = "00000000-0000-4000-8000-000000000002";
        const item = {
          waiting_version: 0,
          waiting_on: null,
          completed_at: null,
          item_id: `next_action:${action}`,
          source_type: "next_action",
          source_id: action,
          source_version: "1",
          source_state: "needs_attention",
          title: "Synthetic task",
          activity_at: "2026-10-30T12:00:00Z",
          hold_until: null,
          unseen: false,
          disposition: "inbox",
          snoozed_until: null,
          section: "inbox",
          base_version: "opaque:1",
          context_label: null,
          due_on: null,
          open_url: null,
          kind_label: "Task",
          merged_source_ids: [action],
          action_id: action,
          action_version: 1,
          deal_id: null,
        };
        window.writes = [];
        const client = createInboxClient(async (name, args) => {
          if (name === "read-home-inbox-v5")
            return {
              ok: true,
              schema_version: "home-inbox.v5",
              engine_marks: true,
              truncated: false,
              limit: 1000,
              items: [item],
              working_collapsed: true,
            };
          window.writes.push({ name, args: structuredClone(args) });
          const done = name === "end-engine-home-step";
          if (done && window.writes.length === 1) return { next_step_id: action, status: "done" };
          Object.assign(item, {
            action_version: done ? 2 : 3,
            source_state: done ? "done" : "needs_attention",
            section: done ? "done" : "inbox",
          });
          return {
            next_step_id: action,
            status: done ? "done" : "open",
            change_id: item.action_version,
          };
        });
        const root = document.querySelector<HTMLElement>("#root");
        if (!root) throw Error("Missing Home root");
        mountInbox(root, client);
      },
      { home: "/home.js", client: "/client.js" },
    );
    await page.getByRole("button", { name: "Mark done", exact: true }).click();
    await page.getByRole("button", { name: "Retry same request", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Undo", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Retry same request", exact: true }).click();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByText("Undone.", { exact: false }).waitFor();
    const writes = await page.evaluate(() => window.writes);
    assert.deepEqual(writes[0], writes[1]);
    const undo = required(writes[2]);
    assert.equal(undo.name, "reopen-engine-home-step");
    assert.ok(record(undo.args));
    assert.equal(undo.args.base_version, 2);
    await page.evaluate(() => dispatchEvent(new Event("doctorcre-session-invalidated")));
    assert.equal(await page.locator("[data-inbox-row]").count(), 0);
  });
