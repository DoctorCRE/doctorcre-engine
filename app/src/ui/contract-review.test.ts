/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { z } from "zod";
import type { DealEmailDraftReceipt, PlanContractReview } from "../../../shared/deals.ts";

const jsonObject = z.record(z.string(), z.unknown());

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

test("the comparison renders with both citations, warnings and questions", () => {
  const page = render({ ...base, comparison });
  const text = page.body.textContent ?? "";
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
  assert.match(
    text,
    /Drafts save to your mailbox for review; nothing is sent automatically\. Only counsel or a partner records how each item is resolved\./,
  );
  assert.doesNotMatch(text, /Nothing is sent or saved from here\./);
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
  assert.match(page.body.textContent ?? "", /Verify the executed lease, delivery and allowance\./);
});

function mountReview(t: TestContext, review: PlanContractReview, deal: string, request: typeof fetch) {
  const { window } = new JSDOM("<main></main>");
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const prior = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, entry] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: entry });
  }
  const host = window.document.querySelector("main");
  assert.ok(host);
  const root = createRoot(host);
  t.after(async () => {
    await act(() => root.unmount());
    window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return {
    document: window.document,
    render: () => act(() => root.render(createElement(ContractReview, { review, deal, request }))),
  };
}

test("contract review saves the counsel note to the mailbox when emails exist and hides save when empty", async (t) => {
  const deal = "00000000-0000-4000-8000-000000000401";
  const draftId = "00000000-0000-4000-8000-000000000402";
  const emptyEmails = new JSDOM(
    renderToStaticMarkup(
      createElement(ContractReview, {
        review: { ...base, comparison: { ...comparison, transmittal: { ...comparison.transmittal, emails: [] } } },
        deal,
        request: async () => new Response(null, { status: 500 }),
      }),
    ),
  ).window.document;
  assert.deepEqual(
    [...emptyEmails.querySelectorAll('section[aria-label="Note to counsel"] button')].map((b) => b.textContent),
    ["Copy note"],
  );

  const posts: Array<Record<string, unknown>> = [];
  const request: typeof fetch = async (input, init) => {
    assert.equal(input, `/api/engine/deals/${deal}/email-draft`);
    assert.equal(init?.method, "POST");
    const body = jsonObject.parse(JSON.parse(String(init.body)));
    posts.push(body);
    const saved: DealEmailDraftReceipt = {
      draft_id: draftId,
      conversation_id: "00000000-0000-4000-8000-000000000403",
      turn_id: draftId,
      version: 1,
      state: "pending",
      approved: false,
      mailbox_user_id: "00000000-0000-4000-8000-000000000404",
      target: { kind: "deal", id: deal },
      recipients: ["counsel@example.test"],
      subject: comparison.transmittal.subject,
      body: comparison.transmittal.body,
      review_href: `/api/engine/doc/email-drafts/${draftId}`,
    };
    return Response.json(saved, { status: 201 });
  };

  const { document, render: mount } = mountReview(t, { ...base, comparison }, deal, request);
  await mount();
  const note = document.querySelector('section[aria-label="Note to counsel"]');
  assert.ok(note);
  assert.deepEqual(
    [...note.querySelectorAll("button")].map((button) => button.textContent),
    ["Save mailbox draft", "Copy note"],
  );
  assert.ok(note.querySelector('a[href^="mailto:counsel@example.test"]'));

  const saveButton = note.querySelector("button");
  assert.ok(saveButton);
  await act(async () => {
    saveButton.click();
  });
  assert.equal(note.querySelector('[role="status"]')?.textContent, "Draft saved to your mailbox.");
  assert.equal(saveButton.disabled, true);
  assert.equal(posts.length, 1);
  assert.equal(posts[0]?.source_kind, "contract_review");
  assert.equal(posts[0]?.label, "Note to counsel");
  assert.deepEqual(posts[0]?.recipients, ["counsel@example.test"]);
});
