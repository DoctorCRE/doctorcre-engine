/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { OpportunityPractice } from "../../../../shared/opportunities.ts";
import { recordInsightExamples } from "../../../../shared/record-insight.ts";
import { createOpportunityClient } from "./client.ts";

const hook = registerHooks({
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    return {
      format: "module",
      source: transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code,
      shortCircuit: true,
    };
  },
});
const { WeeklyReview } = await import("../home/weekly-review.tsx");
hook.deregister();

const checkIn = {
  id: "00000000-0000-4000-8000-000000000010",
  name: "Example Pediatrics",
  href: "/clients?record=00000000-0000-4000-8000-000000000010",
  reason: "Past client — no contact in 104 days",
  last_contact_on: "2026-09-02",
};

function weeklyClient(practices: unknown[], check_ins?: (typeof checkIn)[]) {
  return createOpportunityClient(async () =>
    Response.json({
      contract: "opportunity-week.v1",
      week_of: "2026-12-28",
      practices,
      follow_ups: [],
      prepared: [],
      replies: [],
      unavailable: [],
      check_ins,
    }),
  );
}

async function renderWeek(t: TestContext, check_ins?: (typeof checkIn)[], practices: OpportunityPractice[] = []) {
  const { window } = new JSDOM("<main></main>");
  const { document } = window;
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true };
  Object.assign(globalThis, globals);
  const root = createRoot(document.body);
  t.after(async () => {
    await act(async () => root.unmount());
    window.close();
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
  });

  const client = weeklyClient(practices, check_ins);
  await act(async () => root.render(createElement(WeeklyReview, { client, selectFollowUp: () => {} })));
  assert.match(document.body.textContent, /Practices to review/);
  return document;
}

test("weekly review shows the record link, reason and last contact date", async (t) => {
  const document = await renderWeek(t, [checkIn]);
  const text = document.body.textContent;
  assert.match(text, /Check-ins due/);
  assert.ok(text.includes(checkIn.reason));
  assert.ok(text.includes("Last contact 2026-09-02"));
  assert.equal(document.querySelector(`a[href="${checkIn.href}"]`)?.textContent, checkIn.name);
});

test("weekly review omits the section when no check-ins are due", async (t) => {
  const document = await renderWeek(t, []);
  assert.doesNotMatch(document.body.textContent, /Check-ins due/);
});

test("weekly review accepts an older week without check-ins", async (t) => {
  const document = await renderWeek(t);
  assert.doesNotMatch(document.body.textContent, /Check-ins due/);
});

const practice: OpportunityPractice = {
  id: checkIn.id,
  name: checkIn.name,
  href: `/leads/${checkIn.id}`,
  city: null,
  county: null,
  specialty: null,
  timing: { band: "unknown", window: null, evidence: [] },
  contact: "reachable",
  changes: [],
  review: null,
  suggestion: null,
  research: [],
};

test("S09/S10 week decodes the valid proof and keeps old and malformed rows usable", async () => {
  const { inquiry } = recordInsightExamples;
  const older = { ...practice, id: "00000000-0000-4000-8000-000000000011" };
  const malformed = { ...practice, id: "00000000-0000-4000-8000-000000000012" };
  const { practices } = await weeklyClient([
    older,
    { ...malformed, insight: { ...inquiry, source_id: "" } },
    { ...practice, insight: inquiry },
  ]).week(new AbortController().signal);
  assert.deepEqual(
    practices.map(({ insight, ...row }) => row),
    [older, malformed, practice],
  );
  assert.deepEqual(
    practices.map((row) => row.insight),
    [undefined, undefined, inquiry],
  );
});

const { public_research: registry, practice_match: match, warm_reply: reply } = recordInsightExamples;
const citations = [
  ["registry", registry, registry.source_id, registry.evidence.source_url],
  ["practice_change", match, "a".repeat(64), match.evidence.source_url],
  ["response", reply, reply.source_id, practice.href],
  ["response", reply, "another-enrollment", practice.href],
] as const;
function checkCitation([kind, insight, id, href]: (typeof citations)[number]) {
  test(`S09 Weekly Review folds the ${kind} citation into the practice once`, async (t) => {
    const change = {
      kind,
      id,
      href,
      on: insight.event_date.slice(0, 10),
      text: insight.headline,
      label: "Example source",
    };
    const document = await renderWeek(t, [], [{ ...practice, insight, changes: [change] }]);
    const rows = document.querySelectorAll(".home-weekly-list > li");
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.ok(row);
    assert.equal(row.textContent.split(insight.headline).length, 2);
    assert.equal(row.querySelectorAll("details > summary").length, 1);
    assert.equal(row.querySelector("summary")?.textContent, "Evidence");
    assert.ok(row.querySelector("details")?.textContent.includes(insight.link_reason));
    assert.ok(!row.textContent.includes(insight.source_id));
  });
}

for (const citation of citations) checkCitation(citation);

const distinctChanges = [
  ["registry", registry, registry.evidence.source_url],
  ["practice_change", match, "https://news.example.test/stories/2"],
  ["conversation", reply, practice.href],
] as const;
function checkDistinctChange([kind, insight, href]: (typeof distinctChanges)[number]) {
  test(`Weekly Review keeps a different ${kind} change above the practice evidence`, async (t) => {
    const text = "Example separate change";
    const change = { kind, id: "separate", href, on: "2026-12-27", text, label: "Example source" };
    const document = await renderWeek(t, [], [{ ...practice, insight, changes: [change] }]);
    const row = document.querySelector(".home-weekly-list > li");
    assert.ok(row);
    assert.ok(row.textContent.indexOf(text) > 0);
    assert.ok(row.textContent.indexOf(text) < row.textContent.indexOf(insight.headline));
  });
}

for (const change of distinctChanges) checkDistinctChange(change);
