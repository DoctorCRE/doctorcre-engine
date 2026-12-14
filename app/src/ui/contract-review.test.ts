/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PlanContractReview } from "../../../shared/deals.ts";

type ReviewModule = typeof import("./contract-review.tsx");

const compiled = await build({
  entryPoints: [new URL("./contract-review.tsx", import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  jsx: "automatic",
  logLevel: "silent",
});
const output = compiled.outputFiles[0];
assert.ok(output);
const moduleBag: { exports: unknown } = { exports: {} };
new Function("require", "module", "exports", output.text)(createRequire(import.meta.url), moduleBag, moduleBag.exports);
// Built directly from app/src/ui/contract-review.tsx in this checkout.
const { ContractReview } = moduleBag.exports as ReviewModule;

const base: PlanContractReview = {
  kind: "lease",
  workflow: null,
  steps: [],
  lenders: [],
  dates: [],
  terms: null,
  offers: [],
};

const comparison: NonNullable<PlanContractReview["comparison"]> = {
  draft: "Example lease redline version 2",
  against: ["Accepted offer round 1", "Lease version 1"],
  findings: [
    {
      clause: "rent",
      kind: "change",
      impact: "high",
      summary: "Base rent differs from accepted offer round 1.",
      page: 3,
      agreed_citation: "Accepted offer round 1: $30.00 per sq ft per year",
      draft_citation: "Example lease redline version 2, page 3: $32.00 per sq ft per year",
    },
    {
      clause: "expiration",
      kind: "unreadable",
      impact: "high",
      summary: "Verify expiration date on scanned or unreadable pages. Cannot confirm omission.",
      page: null,
      agreed_citation: "Lease version 1: 2032-01-31",
      draft_citation: "Example lease redline version 2: Unreadable scan (some pages have no readable text)",
    },
  ],
  unreadable_documents: [
    {
      id: "draft",
      name: "Example lease redline",
      version: 2,
      coverage: "partial",
      reason: "some pages have no readable text",
    },
  ],
  questions: ["Rent (page 3): Accepted offer round 1 says $30.00, but the draft says $32.00. Which governs?"],
  transmittal: {
    to: "Example Counsel",
    emails: ["counsel@example.test"],
    subject: "Example Dental Suite: review of Example lease redline version 2",
    body: "Example Counsel,\n\nPlease review the draft & reply.",
  },
};

const render = (review: PlanContractReview) =>
  new JSDOM(renderToStaticMarkup(createElement(ContractReview, { review }))).window.document;

test("the comparison renders inside the collapsed review with both citations, warnings and questions", () => {
  const page = render({ ...base, comparison });
  const details = page.querySelector("details.contract-review");
  assert.ok(details);
  assert.equal(details.hasAttribute("open"), false);
  const text = details.textContent ?? "";
  assert.match(text, /Example lease redline version 2 · compared with Accepted offer round 1 and Lease version 1/);
  assert.match(text, /Changed · high impact · page 3/);
  assert.match(text, /Agreed · Accepted offer round 1: \$30\.00 per sq ft per year/);
  assert.match(text, /Draft · Example lease redline version 2, page 3: \$32\.00 per sq ft per year/);
  assert.match(
    text,
    /Verify · high impact Verify expiration date on scanned or unreadable pages\. Cannot confirm omission\./,
  );
  assert.equal(
    page.querySelector('[role="note"]')?.textContent,
    "Example lease redline version 2 · some pages have no readable text. Nothing on unreadable pages is treated as missing.",
  );
  assert.deepEqual(
    [...page.querySelectorAll("ol li")].map((item) => item.textContent),
    comparison.questions,
  );
  assert.match(text, /Only counsel or a partner records how each item is resolved\./);
});

test("the counsel note is copyable and opens a prefilled email without sending or saving", () => {
  const page = render({ ...base, comparison });
  const note = page.querySelector('section[aria-label="Note to counsel"]');
  assert.ok(note);
  assert.equal(note.querySelector("textarea")?.hasAttribute("readonly"), true);
  assert.equal(note.querySelector("textarea")?.textContent, comparison.transmittal.body);
  assert.equal(
    note.querySelector("a")?.getAttribute("href"),
    "mailto:counsel@example.test?subject=Example%20Dental%20Suite%3A%20review%20of%20Example%20lease%20redline%20version%202&body=Example%20Counsel%2C%0A%0APlease%20review%20the%20draft%20%26%20reply.",
  );
  assert.equal(note.querySelector("button")?.getAttribute("type"), "button");
  assert.equal(page.querySelector("form"), null);
  assert.match(note.textContent ?? "", /To · Example Counsel · counsel@example\.test/);
});

test("an older payload without a comparison still renders the review unchanged", () => {
  const page = render(base);
  assert.equal(page.querySelector('section[aria-label="Draft against agreed terms"]'), null);
  assert.match(page.body.textContent ?? "", /Build-out review/);
});
