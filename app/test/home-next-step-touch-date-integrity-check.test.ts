import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { moduleExports, required } from "./home-check-support.ts";

type HomeModule = Pick<typeof import("../src/ui/home/missing-next-step.tsx"), "mountMissingNextStep">;
type Board = Parameters<ReturnType<HomeModule["mountMissingNextStep"]>["update"]>[0];
const { syntheticBoard } = moduleExports<{ syntheticBoard(overrides: { last_touch: unknown }): Promise<Board> }>(
  await import(import.meta.resolve("../scripts/prove-home-next-step-touch-date-integrity.mjs")),
  { syntheticBoard: "function" },
);
const { outputFiles } = await build({
  entryPoints: ["src/ui/home/missing-next-step.tsx"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "Home",
  jsx: "automatic",
  footer: { js: "globalThis.Home = Home;" },
});
for (const [value, expected] of [
  ["0000-01-01", "Last touch unavailable"],
  ["10000-01-01", "Last touch unavailable"],
  ["2026-02-31", "Last touch unavailable"],
  ["2025-02-29", "Last touch unavailable"],
  ["1900-02-29", "Last touch unavailable"],
  ["2026-00-01", "Last touch unavailable"],
  ["2026-01-00", "Last touch unavailable"],
  ["2026-13-01", "Last touch unavailable"],
  ["2026-04-31", "Last touch unavailable"],
  ["", "Last touch unavailable"],
  ["garbage", "Last touch unavailable"],
  [false, "Last touch unavailable"],
  [0, "Last touch unavailable"],
  [undefined, "Last touch unavailable"],
  [{}, "Last touch unavailable"],
  ["2026-02-28garbage", "Last touch unavailable"],
  ["2026-02-28T23:00:00-06:00", "Last touch unavailable"],
  ["2026-02-28T00:00:00Z", "Last touch unavailable"],
  [null, "No last touch"],
  ["2028-02-29", "Last touch Feb 29"],
  ["2000-02-29", "Last touch Feb 29"],
  ["2026-03-01", "Last touch Mar 1"],
  ["0096-02-29", "Last touch Feb 29"],
] satisfies [unknown, string][])
  test(`mount renders ${JSON.stringify(value)} as ${expected}`, { timeout: 5000 }, async (t) => {
    const dom = new JSDOM("<main></main>", { runScripts: "dangerously", pretendToBeVisual: true });
    dom.window.eval(required(outputFiles[0]).text);
    const host = required(dom.window.document.querySelector("main"));
    const home: unknown = dom.window.Home;
    const { mountMissingNextStep } = moduleExports<HomeModule>(home, { mountMissingNextStep: "function" });
    const view = mountMissingNextStep(host, { joe: "Joe" });
    t.after(() => {
      view.dispose();
      dom.window.close();
    });
    const board = await syntheticBoard({ last_touch: value });
    await new Promise<void>((resolve) => {
      const observer = new dom.window.MutationObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(host, { childList: true });
      t.after(() => observer.disconnect());
      view.update(board, "mine");
    });
    assert.equal(host.querySelector("a div span")?.textContent, expected);
    assert.equal(
      required(host.querySelector("a")).getAttribute("href"),
      "/deals?deal=synthetic%2F0%3F&focus=next-step",
    );
    assert.match(required(host.textContent), /Synthetic deal 0.*Negotiation/);
  });
