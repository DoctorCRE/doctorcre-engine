/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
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

async function renderWeek(t: TestContext, check_ins?: (typeof checkIn)[]) {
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

  const client = createOpportunityClient(async () =>
    Response.json({
      contract: "opportunity-week.v1",
      week_of: "2026-12-14",
      practices: [],
      follow_ups: [],
      prepared: [],
      replies: [],
      unavailable: [],
      check_ins,
    }),
  );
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
