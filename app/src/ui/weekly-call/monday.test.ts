/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import type { WeeklyCallRosterDeal, WeeklyCallSnapshot } from "./client.ts";

type MondayModule = typeof import("./monday.tsx");
type SnapshotListener = (snapshot: WeeklyCallSnapshot | null) => void;

const listeners: SnapshotListener[] = [];
const callId = "11111111-1111-4111-8111-111111111101";
const activeDealId = "22222222-2222-4222-8222-222222222201";
const parkedDealId = "22222222-2222-4222-8222-222222222202";

const compiled = await build({
  entryPoints: [new URL("./monday.tsx", import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  jsx: "automatic",
  logLevel: "silent",
  plugins: [
    {
      name: "stub-monday-call-collaborators",
      setup(plugin) {
        plugin.onResolve({ filter: /^\.\/workspace\.tsx$/ }, (args) => ({
          path: args.path,
          namespace: "stub-workspace",
        }));
        plugin.onLoad({ filter: /.*/, namespace: "stub-workspace" }, () => ({
          contents: `
            export function mountWeeklyCallWorkspace(_host, options) {
              globalThis.__weeklyCallMondayListeners.push(options.onSnapshotChange);
              return { update() {}, notifyLive() {}, unmount() {} };
            }
          `,
        }));
        plugin.onResolve({ filter: /^\.\.\/live-channel\.ts$/ }, (args) => ({
          path: args.path,
          namespace: "stub-live",
        }));
        plugin.onLoad({ filter: /.*/, namespace: "stub-live" }, () => ({
          contents: `
            export function joinWeeklyCall() { return { focus() {}, move() {}, leave() {} }; }
            export function mountLiveRefresh() { return () => {}; }
          `,
        }));
        plugin.onResolve({ filter: /^\.\/pointer\.ts$/ }, (args) => ({ path: args.path, namespace: "stub-pointer" }));
        plugin.onLoad({ filter: /.*/, namespace: "stub-pointer" }, () => ({
          contents: `
            export function mountPeerPointers() { return { paint() {}, dispose() {} }; }
            export function samplePointer() { return null; }
          `,
        }));
        plugin.onResolve({ filter: /^\.\/recorder\.tsx$|^\.\.\/home\/weekly-email\.tsx$/ }, (args) => ({
          path: args.path,
          namespace: "stub-ui",
        }));
        plugin.onLoad({ filter: /.*/, namespace: "stub-ui" }, () => ({
          contents: `
            export function WeeklyCallRecorder() { return null; }
            export function WeeklyEmailReview() { return null; }
          `,
        }));
      },
    },
  ],
});

const output = compiled.outputFiles[0];
assert.ok(output);
const { window: testWindow } = new JSDOM(`<div id="host"></div>`);
const moduleBag: { exports: unknown } = { exports: {} };
const globalBag: Record<string, unknown> = globalThis;
globalBag.__weeklyCallMondayListeners = listeners;
try {
  new Function("require", "module", "exports", "AbortController", output.text)(
    createRequire(import.meta.url),
    moduleBag,
    moduleBag.exports,
    testWindow.AbortController,
  );
} finally {
  delete globalBag.__weeklyCallMondayListeners;
}
// Built directly from app/src/ui/weekly-call/monday.tsx in this checkout.
const { mountWeeklyCallMonday } = moduleBag.exports as MondayModule;

function rosterDeal(id: string, name: string, active: boolean): WeeklyCallRosterDeal {
  return {
    id,
    name,
    owner: "joe",
    phase: "negotiation",
    scope: "local",
    account_name: null,
    active,
    unavailable_reason: active ? null : "Parked",
    next_step: "Confirm counter terms",
    due_on: "2026-12-18",
    latest_note: null,
    notes: [],
    evidence_revision: 1,
  };
}

function snapshotWith(roster: WeeklyCallRosterDeal[]): WeeklyCallSnapshot {
  return {
    viewer: "joe",
    call: {
      id: callId,
      week_of: "2026-12-14",
      opened_by: "joe",
      started_at: "2026-12-14T16:00:00.000Z",
      ended_at: null,
      window_start: null,
      revision: 1,
      prepared_revision: null,
    },
    roster,
    inputs: [],
    excerpts: [],
    coverage: [],
  };
}

test("mountWeeklyCallMonday reports only active roster deal IDs to onCallRoster", (t) => {
  const host = testWindow.document.getElementById("host");
  assert.ok(host);
  t.after(() => testWindow.close());
  listeners.length = 0;
  globalBag.__weeklyCallMondayListeners = listeners;
  t.after(() => {
    delete globalBag.__weeklyCallMondayListeners;
  });

  const reported: string[][] = [];
  const mounted = mountWeeklyCallMonday(
    host,
    {
      weekOf: "2026-12-14",
      session: {
        viewer: "joe",
        csrfToken: "synthetic",
        readOnly: false,
        fetch: async () => new Response(null, { status: 404 }),
      },
    },
    (ids) => reported.push([...ids]),
  );
  const onSnapshot = listeners[0];
  assert.ok(onSnapshot);

  onSnapshot(
    snapshotWith([
      rosterDeal(activeDealId, "Example Northside Clinic", true),
      rosterDeal(parkedDealId, "Example Oakridge Dental", true),
    ]),
  );
  assert.deepEqual(reported, [[activeDealId, parkedDealId]]);

  onSnapshot(
    snapshotWith([
      rosterDeal(activeDealId, "Example Northside Clinic", true),
      rosterDeal(parkedDealId, "Example Oakridge Dental", false),
    ]),
  );
  assert.deepEqual(reported, [[activeDealId, parkedDealId], [activeDealId]]);

  onSnapshot(
    snapshotWith([
      rosterDeal(activeDealId, "Example Northside Clinic", true),
      rosterDeal(parkedDealId, "Example Oakridge Dental", false),
    ]),
  );
  assert.equal(reported.length, 2, "unchanged active roster set does not re-emit");

  mounted.unmount();
  assert.deepEqual(reported, [[activeDealId, parkedDealId], [activeDealId], []]);
});
