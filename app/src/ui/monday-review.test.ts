/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";

type ReviewModule = typeof import("./monday-review.tsx");

const compiled = await build({
  entryPoints: [new URL("./monday-review.tsx", import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  jsx: "automatic",
  logLevel: "silent",
  plugins: [
    {
      name: "stub-private-draft",
      setup(plugin) {
        plugin.onResolve({ filter: /private-editor-draft/ }, (args) => ({ path: args.path, namespace: "stub" }));
        plugin.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: `export function privateEditorDraft() { return { read: () => "", write: () => {} }; }`,
        }));
      },
    },
  ],
});
const output = compiled.outputFiles[0];
assert.ok(output);
const moduleBag: { exports: unknown } = { exports: {} };
new Function("require", "module", "exports", output.text)(createRequire(import.meta.url), moduleBag, moduleBag.exports);
// Built directly from app/src/ui/monday-review.tsx in this checkout.
const { parseReview, resolveReviewWeek, reviewSections, reviewWeekUrl } = moduleBag.exports as ReviewModule;

const sample = parseReview({
  items: [
    {
      deal_id: "deal-active",
      name: "Example Northside Clinic",
      owner: "joe",
      phase: "negotiation",
      next_step: "Confirm counter terms",
      seen_change_id: 1,
      since_review: { status: "changed", highlights: ["1 offer changed"] },
    },
    {
      deal_id: "deal-parked",
      name: "Example Oakridge Dental",
      owner: "joe",
      phase: "negotiation",
      operating_state: "parked",
      seen_change_id: 1,
      since_review: { status: "changed", highlights: ["Deal parked"] },
    },
    {
      deal_id: "deal-ended",
      name: "Example Riverview Ortho",
      owner: "dell",
      phase: "closing",
      state: "closed",
      seen_change_id: 1,
    },
    {
      deal_id: "deal-quiet-lost",
      name: "Example Harbor Urgent Care",
      owner: "dell",
      phase: "research",
      state: "lost",
      seen_change_id: 1,
      since_review: { status: "quiet", highlights: [] },
    },
    {
      party_id: "prospect-1",
      name: "Example Bayside Pediatrics",
      seen_change_id: 1,
      state: "open",
    },
    {
      party_id: "deal-active",
      name: "Example Shared Id Prospect",
      seen_change_id: 1,
      state: "open",
    },
  ],
}).items;

test("reviewSections keeps every deal and prospect when no weekly call roster is active", () => {
  const { primary, quiet } = reviewSections(sample, {
    stage: null,
    unreviewed: false,
    callDealIds: new Set(),
    query: "",
    selected: null,
  });
  assert.deepEqual(
    primary.map((row) => `${row.kind}:${row.id}`),
    ["deal:deal-active", "deal:deal-parked", "deal:deal-ended", "prospect:prospect-1", "prospect:deal-active"],
  );
  assert.deepEqual(
    quiet.map((row) => `${row.kind}:${row.id}`),
    ["deal:deal-quiet-lost"],
  );
});

test("reviewSections excludes only deals in the active weekly call roster and keeps parked, ended, and prospects", () => {
  const { primary, quiet } = reviewSections(sample, {
    stage: null,
    unreviewed: false,
    callDealIds: new Set(["deal-active"]),
    query: "",
    selected: null,
  });
  assert.deepEqual(
    primary.map((row) => `${row.kind}:${row.id}`),
    ["deal:deal-parked", "deal:deal-ended", "prospect:prospect-1", "prospect:deal-active"],
  );
  assert.deepEqual(
    quiet.map((row) => `${row.kind}:${row.id}`),
    ["deal:deal-quiet-lost"],
  );
});

test("reviewSections filters kept parked deals by stage and search while a weekly call is active", () => {
  const parkedOnly = reviewSections(sample, {
    stage: "parked",
    unreviewed: false,
    callDealIds: new Set(["deal-active"]),
    query: "",
    selected: null,
  });
  assert.deepEqual(
    parkedOnly.primary.map((row) => row.id),
    ["deal-parked"],
  );
  assert.deepEqual(parkedOnly.quiet, []);

  const searched = reviewSections(sample, {
    stage: null,
    unreviewed: false,
    callDealIds: new Set(["deal-active"]),
    query: "riverview",
    selected: null,
  });
  assert.deepEqual(
    searched.primary.map((row) => row.id),
    ["deal-ended"],
  );
});

test("resolveReviewWeek honors valid recent Mondays and falls back to current Monday for invalid values", () => {
  // Wednesday 2026-12-16 -> current week's Monday is 2026-12-14, previous Monday is 2026-12-07.
  assert.deepEqual(resolveReviewWeek(null, "2026-12-16"), {
    weekOf: "2026-12-14",
    currentWeek: "2026-12-14",
    previousWeek: "2026-12-07",
    canGoPrevious: true,
    isCurrent: true,
  });

  // Valid previous Monday is honored.
  assert.deepEqual(resolveReviewWeek("2026-12-07", "2026-12-16"), {
    weekOf: "2026-12-07",
    currentWeek: "2026-12-14",
    previousWeek: "2026-11-30",
    canGoPrevious: true,
    isCurrent: false,
  });

  // After Sunday midnight (Monday 2026-12-21), last week's Monday (2026-12-14) is honored.
  assert.deepEqual(resolveReviewWeek("2026-12-14", "2026-12-21"), {
    weekOf: "2026-12-14",
    currentWeek: "2026-12-21",
    previousWeek: "2026-12-07",
    canGoPrevious: true,
    isCurrent: false,
  });

  // Invalid values (including a past non-Monday like 2026-12-08) fall back cleanly to current Monday.
  for (const bad of [
    "2026-12-08",
    "2026-12-15",
    "2026-12-21",
    "2026-02-30",
    "2020-01-06",
    "0000-01-03",
    "not-a-date",
    "",
  ]) {
    assert.equal(resolveReviewWeek(bad, "2026-12-16").weekOf, "2026-12-14", `expected fallback for ${bad}`);
  }
});

test("reviewWeekUrl updates week parameter, clears item, and preserves other query parameters", () => {
  assert.equal(
    reviewWeekUrl("https://app.example.test/deals?view=review&mode=live&item=deal-1", "2026-12-07"),
    "/deals?view=review&mode=live&week=2026-12-07",
  );
  assert.equal(
    reviewWeekUrl("https://app.example.test/deals?view=review&mode=live&week=2026-12-07&item=deal-1", null),
    "/deals?view=review&mode=live",
  );
});
