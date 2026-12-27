/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act } from "react";
import { recordInsightExamples } from "../../../shared/record-insight.ts";
import { authorLabel } from "./js/client.ts";
import { parseReviewFacts } from "./monday-review-facts.ts";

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
const reviewModule = moduleBag.exports as ReviewModule;
const { mountMondayReview, parseReview, resolveReviewWeek, reviewSections, reviewWeekUrl } = reviewModule;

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

const { opener_prompt: _question, ...personal } = recordInsightExamples.inquiry;
const reviewDeal = {
  deal_id: "00000000-0000-4000-8000-000000000051",
  name: "Example Search",
  owner: "joe",
  phase: "research",
  next_step: "Check decision date",
  ball: "joe",
  since_review: { status: "changed", highlights: ["1 call"] },
};

test("S09/S10 review facts retain a valid proof, skip malformed additions and preserve older weeks", () => {
  const original = parseReviewFacts(reviewDeal);
  assert.equal(original.ball, "joe");
  assert.deepEqual(original.since?.highlights, ["1 call"]);
  assert.equal("insight" in original && original.insight !== undefined, false);
  const broken = parseReviewFacts({ ...reviewDeal, insight: { ...personal, source_id: "" } });
  assert.deepEqual(broken, original);
  const prior = parseReview({ week_of: "2026-12-21", items: [reviewDeal] });
  assert.deepEqual(prior.items[0]?.facts, original);
  assert.deepEqual(parseReviewFacts({ ...reviewDeal, insight: personal }), { ...original, insight: personal });
});

test("S09/S10 Monday's call row keeps one Client context disclosure and leaves Enter and Space to Evidence", async (t) => {
  const { window } = new JSDOM("<main></main>", { url: "https://app.example.test/deals?view=review" });
  const { document, history, location, HTMLElement, AbortController } = window;
  document.documentElement.scrollTo = () => {};
  const globals = { window, document, history, location, HTMLElement, AbortController, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [name, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.after(() => window.close());
  const weekOf = "2026-12-28";
  const { deal_id: id, name, owner, phase, next_step } = reviewDeal;
  const snapshot = {
    viewer: "joe",
    call: {
      id: "00000000-0000-4000-8000-000000000052",
      week_of: weekOf,
      opened_by: "joe",
      started_at: "2026-12-28T17:00:00Z",
      ended_at: null,
      window_start: null,
      revision: 1,
      prepared_revision: null,
    },
    roster: [
      {
        id,
        name,
        owner,
        phase,
        next_step,
        due_on: null,
        scope: "local",
        account_name: null,
        active: true,
        notes: [],
        evidence_revision: 1,
      },
    ],
    coverage: [{ deal_id: id, status: "pending", discussed: false, preparation: null }],
    inputs: [],
    excerpts: [],
  };
  const review = {
    items: [
      { ...reviewDeal, insight: personal },
      { party_id: "prospect", name: "Example Prospect", insight: recordInsightExamples.public_research },
    ],
  };
  await act(async () =>
    mountMondayReview(
      document.body,
      {
        read: async () => ({ review, canEdit: false }),
        edits: async () => assert.fail("unexpected edit"),
        dealNotes: async () => [],
        phaseLabel: (s) => s,
        dateLabel: (s) => s,
        timeLabel: (s) => s ?? "",
        authorLabel: (s) => s ?? "",
      },
      {
        weekOf,
        session: { viewer: "joe", readOnly: true, csrfToken: "example", fetch: async () => Response.json(snapshot) },
      },
    ),
  );
  const row = document.querySelector("li[tabindex][data-call-deal]");
  assert.ok(row, document.body.textContent);
  assert.ok(row.textContent.includes(next_step));
  assert.ok(row.textContent.includes("1 call"));
  const prospect = document.querySelector(".monday-review-item");
  assert.ok(prospect);
  assert.ok(prospect.textContent.includes("Example Prospect"));
  assert.doesNotMatch(prospect.textContent, /Client context/);
  assert.equal(document.body.textContent.split(personal.headline).length, 2);
  assert.match(row.textContent, /Client context/);
  assert.ok(prospect.textContent.includes(recordInsightExamples.public_research.headline));
  const summaries = [...row.querySelectorAll("details > summary")].filter((el) => el.textContent === "Evidence");
  assert.equal(summaries.length, 1);
  const summary = summaries[0];
  assert.ok(summary instanceof HTMLElement);
  summary.focus();
  const press = async (key: string) => {
    const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await act(async () => {
      summary.dispatchEvent(event);
    });
    assert.equal(event.defaultPrevented, false);
    assert.equal(document.activeElement, summary);
  };
  await press("Enter");
  await press(" ");
});

test("Monday review notes omit the author and separator when authorLabel is empty", async (t) => {
  const { window } = new JSDOM("<main></main>", { url: "https://app.example.test/deals?view=review" });
  const { document, history, location, HTMLElement, AbortController } = window;
  document.documentElement.scrollTo = () => {};
  const globals = { window, document, history, location, HTMLElement, AbortController, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [name, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.after(() => window.close());

  const review = {
    items: [
      {
        party_id: "prospect-old",
        name: "Example Imported Prospect",
        latest_note: { by: "old_system", at: "2026-01-02T15:00:00Z", summary: "Imported note" },
      },
      {
        party_id: "prospect-joe",
        name: "Example Partner Prospect",
        latest_note: { by: "joe", at: "2026-01-03T15:00:00Z", summary: "Partner note" },
      },
    ],
  };

  await act(async () =>
    mountMondayReview(document.body, {
      read: async () => ({ review, canEdit: false }),
      edits: async () => assert.fail("unexpected edit"),
      dealNotes: async () => [],
      phaseLabel: (s) => s,
      dateLabel: (s) => s,
      timeLabel: (s) => (s === "2026-01-02T15:00:00Z" ? "Jan 2" : "Jan 3"),
      authorLabel,
    }),
  );

  const cards = [...document.querySelectorAll(".monday-review-item")];
  const oldCard = cards.find((card) => card.textContent?.includes("Example Imported Prospect"));
  const joeCard = cards.find((card) => card.textContent?.includes("Example Partner Prospect"));
  assert.ok(oldCard);
  assert.ok(joeCard);
  const oldNoteHeader = oldCard.querySelector(".note-original")?.previousElementSibling;
  assert.ok(oldNoteHeader);
  assert.equal(oldNoteHeader.querySelector("strong")?.tagName ?? null, null);
  assert.equal(oldNoteHeader.textContent, "Jan 2");
  const joeNoteHeader = joeCard.querySelector(".note-original")?.previousElementSibling;
  assert.ok(joeNoteHeader);
  assert.equal(joeNoteHeader.querySelector("strong")?.textContent, "Joe");
  assert.equal(joeNoteHeader.textContent, "Joe · Jan 3");
});
