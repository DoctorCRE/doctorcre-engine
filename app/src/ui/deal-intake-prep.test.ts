/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PlanIntakePrep } from "../../../shared/deals.ts";

type PrepModule = typeof import("./deal-intake-prep.tsx");

const compiled = await build({
  entryPoints: [new URL("./deal-intake-prep.tsx", import.meta.url).pathname],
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
// Built directly from app/src/ui/deal-intake-prep.tsx in this checkout.
const { IntakePrepSection } = moduleBag.exports as PrepModule;

const prep: PlanIntakePrep = {
  representation: { state: "awaiting_signature", detail: "Sent and awaiting signature: Example agreement." },
  holds: ["The representation agreement is not signed yet. Hold welcome and listing-side outreach until it is."],
  welcome: {
    to: "Example Dental PLLC",
    emails: ["office@example.test"],
    subject: "Example Relocation: welcome",
    body: "Hello & welcome,\n\n1. How many square feet?",
  },
  feasibility: {
    verified: [{ label: "Size", value: "2,400–3,000 SF", source: "Space need “Example need”" }],
    unverified: [{ label: "Target move-in", question: "When does the client need to be open in the new space?" }],
  },
  guidance: [
    {
      step: "Requirements",
      title: "Confirm operatory count",
      notes: "Ask early.",
      sources: [
        {
          id: "s1",
          locator: "Example playbook p.2",
          observed_on: null,
          document_id: null,
          activity_id: null,
          deal_id: null,
        },
      ],
      freshness: { due_on: "2027-01-01", stale: false },
    },
  ],
  team: [
    {
      role: "attorney",
      label: "Attorney",
      reason: "Reviews the LOI and the final agreement before the client signs.",
      on_deal: [{ name: "Example Counsel", email: "counsel@example.test", phone: null }],
      introduction: {
        to: "Example Counsel",
        emails: ["counsel@example.test"],
        subject: "Example: introduction",
        body: "Hi",
      },
    },
    {
      role: "contractor",
      label: "Contractor",
      reason: "Prices the build-out so improvement terms match real costs.",
      on_deal: [],
      introduction: { to: "Client", emails: [], subject: "Example: contractor introduction", body: "Hi" },
    },
  ],
  market: [
    { label: "Market agent", state: "missing", detail: "No market agent assigned." },
    { label: "Target market", state: "ready", detail: "Example City" },
  ],
};

const render = (value: PlanIntakePrep | undefined) =>
  new JSDOM(renderToStaticMarkup(createElement(IntakePrepSection, { prep: value }))).window.document;

test("plans read before intake prep render nothing", () => {
  assert.equal(renderToStaticMarkup(createElement(IntakePrepSection, { prep: undefined })), "");
});

test("intake prep starts folded with outreach holds in its heading and alert", () => {
  const document = render(prep);
  const details = document.querySelector("details.intake-prep");
  assert.ok(details);
  assert.equal(details.hasAttribute("open"), false);
  assert.equal(document.querySelector("summary")?.textContent, "Intake & team prep · Hold outreach");
  assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /not signed yet/);
  assert.equal(document.querySelector("p[data-state]")?.getAttribute("data-state"), "awaiting_signature");
  assert.equal(render({ ...prep, holds: [] }).querySelector('[role="alert"]'), null);
  assert.equal(render({ ...prep, holds: [] }).querySelector("summary")?.textContent, "Intake & team prep");
});

test("verified facts carry their source apart from the assumptions to confirm", () => {
  const document = render(prep);
  assert.equal(
    document.querySelector('[aria-label="Verified facts"]')?.textContent,
    "Size · 2,400–3,000 SF · Space need “Example need”",
  );
  assert.equal(
    document.querySelector('[aria-label="Unverified assumptions"]')?.textContent,
    "Target move-in · When does the client need to be open in the new space?",
  );
  const guidance = document.querySelector('[aria-label="Playbook guidance"]')?.textContent ?? "";
  assert.match(guidance, /Requirements · Confirm operatory count/);
  assert.match(guidance, /Ask early\./);
  assert.match(guidance, /Example playbook p\.2/);
  assert.doesNotMatch(guidance, /Stale/);
});

test("guidance cites a locator-free filed source and flags an overdue review", () => {
  const [rule] = prep.guidance;
  assert.ok(rule);
  const document = render({
    ...prep,
    guidance: [
      {
        ...rule,
        sources: [
          {
            id: "s2",
            locator: null,
            observed_on: "2026-01-05",
            document_id: "doc-1",
            activity_id: null,
            deal_id: null,
          },
          {
            id: "s3",
            locator: null,
            observed_on: null,
            document_id: null,
            activity_id: "activity-1",
            deal_id: null,
          },
        ],
        freshness: { due_on: "2026-02-01", stale: true },
      },
    ],
  });
  const guidance = document.querySelector('[aria-label="Playbook guidance"]');
  assert.match(guidance?.textContent ?? "", /Stale · Review due Feb 1, 2026/);
  assert.equal(guidance?.querySelector("a")?.getAttribute("href"), "/api/engine/documents/doc-1");
  assert.match(guidance?.textContent ?? "", /Filed document · Jan 5, 2026/);
  assert.match(guidance?.textContent ?? "", /Recorded activity/);
});

test("each draft is separate with Copy, and Mail appears only for a reviewed recipient", () => {
  const document = render(prep);
  assert.deepEqual(
    [...document.querySelectorAll("section:not([aria-label=Sources])")].map((section) =>
      section.getAttribute("aria-label"),
    ),
    ["Welcome note", "Attorney introduction", "Contractor introduction"],
  );
  assert.equal(document.querySelectorAll("form").length, 0);
  assert.deepEqual(
    [...document.querySelectorAll("button")].map((button) => button.textContent),
    ["Copy", "Copy", "Copy"],
  );
  assert.deepEqual(
    [...document.querySelectorAll("a")].map((link) => link.getAttribute("href")),
    [
      "mailto:office@example.test?subject=Example%20Relocation%3A%20welcome&body=Hello%20%26%20welcome%2C%0A%0A1.%20How%20many%20square%20feet%3F",
      "mailto:counsel@example.test?subject=Example%3A%20introduction&body=Hi",
    ],
  );
  const contractor = document.querySelector('section[aria-label="Contractor introduction"]')?.textContent ?? "";
  assert.match(contractor, /No reviewed email on file\. Copy only\./);
  assert.match(
    document.querySelector('[data-role="attorney"]')?.textContent ?? "",
    /On the deal: Example Counsel \(counsel@example\.test\)/,
  );
  assert.match(document.querySelector('[data-role="contractor"]')?.textContent ?? "", /Needs an introduction/);
  assert.deepEqual(
    [...document.querySelectorAll("li[data-state]")].map((item) => item.getAttribute("data-state")),
    ["missing", "ready"],
  );
  assert.match(
    document.body.textContent ?? "",
    /Nothing is sent, saved or added to the deal from here\. A partner makes each decision by hand\./,
  );
});
