import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { expect } from "@playwright/test";
import type { Page, WebSocketRoute } from "playwright";
import { uiBundle } from "../scripts/ui-bundle.mjs";
import { chromium } from "./browser-harness.mjs";

const call = "00000000-0000-4000-8000-000000000101";
const deals = Array.from({ length: 8 }, (_, index) => `00000000-0000-4000-8000-0000000000${String(index + 11)}`);
const target = deals[2] ?? "";
const fixture = `<!doctype html><html><body style="margin: 0; font: 16px system-ui">
  <footer id="appStatusLine"></footer>
  <input id="search" aria-label="Search deals">
  <ol id="deals" style="height: 200px; margin: 0 24px; padding: 0; overflow: auto; list-style: none">
    ${deals
      .map(
        (id, index) => `<li data-call-deal="${id}" style="display: flex; height: 40px">
      <span style="width: 120px">Example deal ${index + 1}</span>
      <span data-call-anchor="note" style="flex: 1">Example note</span>
      <span data-call-anchor="next_step" style="width: 160px">Example step</span></li>`,
      )
      .join("")}
  </ol></body></html>`;

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

// A relay standing in for the hub: each partner sees the other present, and Joe's motion reaches Dell.
function relay() {
  const sockets = new Map<"joe" | "dell", WebSocketRoute>();
  return (partner: "joe" | "dell") => (socket: WebSocketRoute) => {
    sockets.set(partner, socket);
    const other = partner === "joe" ? "dell" : "joe";
    socket.send(JSON.stringify({ type: "hello", epoch: "fixture", seq: 0 }));
    socket.onMessage((data) => {
      if (data === "ping") return socket.send("pong");
      const message = JSON.parse(String(data));
      if (message.type === "call_join")
        for (const [name, peer] of sockets)
          peer.send(
            JSON.stringify({
              type: "call_presence",
              sessionId: call,
              peers: sockets.has(name === "joe" ? "dell" : "joe")
                ? [{ partner: name === "joe" ? "dell" : "joe", dealId: null, field: null }]
                : [],
            }),
          );
      if (message.type === "call_pointer" || message.type === "call_clear")
        sockets.get(other)?.send(JSON.stringify({ ...message, partner }));
    });
  };
}

async function open(page: Page, sources: { live: string; pointer: string }) {
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: fixture }));
  await page.goto("http://fixture.test/deals/monday-review");
  await page.locator("#search").focus();
  await page.evaluate(
    async ({ live, pointer, call }) => {
      const channel = await import(`data:text/javascript;base64,${live}`);
      const peers = await import(`data:text/javascript;base64,${pointer}`);
      const list = document.querySelector<HTMLElement>("#deals");
      const status = document.querySelector<HTMLElement>("#appStatusLine");
      if (!list || !status) throw Error("Fixture list missing");
      channel.mountLiveChannel(document, status);
      const overlay = peers.mountPeerPointers(list);
      const joined = channel.joinWeeklyCall(document, call, (view: { pointers: unknown[] }) =>
        overlay.paint(view.pointers),
      );
      list.addEventListener("pointermove", (event) => joined.move(peers.samplePointer(list, event)));
      list.addEventListener("pointerleave", () => joined.move(null));
    },
    { ...sources, call },
  );
}

const placement = (page: Page) =>
  page.evaluate((dealId) => {
    const cell = document
      .querySelector(`[data-call-deal="${dealId}"] [data-call-anchor="note"]`)
      ?.getBoundingClientRect();
    const mark = document.querySelector<HTMLElement>("[data-call-pointer='joe']");
    const spot = mark?.getBoundingClientRect();
    return {
      shown: !!mark && !mark.hidden,
      inside:
        !!cell &&
        !!spot &&
        spot.left >= cell.left &&
        spot.left <= cell.right &&
        spot.top >= cell.top &&
        spot.top <= cell.bottom,
      x: cell && spot ? (spot.left - cell.left) / cell.width : null,
      focus: document.activeElement?.id,
    };
  }, target);

test("Dell sees Joe's pointer in the same cell across widths while reordering, filtering and scrolling", {
  timeout: 120_000,
}, async (t) => {
  const sources = {
    live: (await uiBundle(read, "src/ui/live-channel.ts")).toString("base64"),
    pointer: (await uiBundle(read, "src/ui/weekly-call/pointer.ts")).toString("base64"),
  };
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [senderWidth, receiverWidth] of [
    [1280, 720],
    [720, 1280],
  ] as const) {
    await t.test(`${senderWidth} to ${receiverWidth}`, async (t) => {
      const connect = relay();
      const joe = await browser.newPage({ viewport: { width: senderWidth, height: 600 } });
      const dell = await browser.newPage({ viewport: { width: receiverWidth, height: 600 } });
      t.after(() => Promise.all([joe.close(), dell.close()]));
      await joe.routeWebSocket("**/api/engine/live", connect("joe"));
      await dell.routeWebSocket("**/api/engine/live", connect("dell"));
      // A paused clock keeps the 3 s idle hide out of the way.
      await dell.clock.install({ time: 0 });
      await dell.clock.pauseAt(1_000);
      await open(dell, sources);
      await open(joe, sources);

      const cell = joe.locator(`[data-call-deal="${target}"] [data-call-anchor="note"]`);
      const box = await cell.boundingBox();
      assert.ok(box);
      await joe.mouse.move(box.x + box.width / 4, box.y + box.height / 2);
      await expect.poll(async () => (await placement(dell)).shown).toBe(true);
      const first = await placement(dell);
      assert.equal(first.inside, true);
      assert.ok(Math.abs((first.x ?? 0) - 0.25) < 0.01, `same fraction ${first.x}`);

      await dell.evaluate((dealId) => {
        const row = document.querySelector(`[data-call-deal="${dealId}"]`);
        if (row) document.querySelector("#deals")?.prepend(row);
      }, target);
      await expect.poll(async () => (await placement(dell)).inside).toBe(true);

      const filter = (shown: boolean) =>
        dell.evaluate(
          ({ dealId, shown }) => {
            const row = document.querySelector<HTMLElement>(`[data-call-deal="${dealId}"]`);
            if (row) row.style.display = shown ? "flex" : "none";
          },
          { dealId: target, shown },
        );
      await filter(false);
      await expect.poll(async () => (await placement(dell)).shown).toBe(false);
      await filter(true);
      await expect.poll(async () => (await placement(dell)).inside).toBe(true);

      await dell.locator("#deals").evaluate((list) => list.scrollTo({ top: list.scrollHeight }));
      await expect.poll(async () => (await placement(dell)).shown).toBe(false);
      await dell.locator("#deals").evaluate((list) => list.scrollTo({ top: 0 }));
      await expect.poll(async () => (await placement(dell)).inside).toBe(true);
      assert.equal((await placement(dell)).focus, "search", "no focus theft");

      await joe.mouse.move(1, 590);
      await expect.poll(async () => (await placement(dell)).shown).toBe(false);
      await joe.mouse.move(box.x + box.width / 4, box.y + box.height / 2);
      await expect.poll(async () => (await placement(dell)).shown).toBe(true);
      await dell.clock.runFor(3_000);
      await expect.poll(async () => (await placement(dell)).shown).toBe(false);
    });
  }
});
