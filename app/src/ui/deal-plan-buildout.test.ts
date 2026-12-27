/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import type { DealBuildout } from "../../../shared/buildout.ts";
import type { DealEmailDraftReceipt } from "../../../shared/deals.ts";

const jsonObject = z.record(z.string(), z.unknown());

const compiled = await build({
  entryPoints: [new URL("./deal-plan-buildout.tsx", import.meta.url).pathname],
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
// Built directly from app/src/ui/deal-plan-buildout.tsx in this checkout.
const { BuildoutSection } = moduleBag.exports as typeof import("./deal-plan-buildout.tsx");

const deal = "00000000-0000-4000-8000-000000000501";
const draftId = "00000000-0000-4000-8000-000000000502";

const buildout: DealBuildout = {
  allowance: null,
  offer_allowance: null,
  trades: [],
  bids: [],
  change_orders: [],
  proof: [{ need: "paid_invoices", files: [] }],
  delivery: null,
  rent_start: { basis: "unknown" },
  commencement: { basis: "unknown" },
  occupancy: { state: "unknown" },
  estoppels: [],
  flags: [],
  drafts: [
    {
      kind: "missing_bid",
      to: "Example Builder",
      emails: ["builder@example.test"],
      subject: "Example Suite: missing HVAC bid",
      body: "Hello,\n\nPlease send pricing for HVAC.",
    },
    {
      kind: "estoppel",
      to: "Example Landlord",
      emails: [],
      subject: "Example Suite: estoppel request",
      body: "Hello,\n\nPlease send the estoppel.",
    },
  ],
};

function setup(t: TestContext, request: typeof fetch) {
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
    window,
    document: window.document,
    render: () => act(() => root.render(createElement(BuildoutSection, { deal, request, revision: 1 }))),
  };
}

test("buildout drafts show Save mailbox draft only with emails, reuse idempotency_key on retry, and keep fallbacks", async (t) => {
  const posts: Array<Record<string, unknown>> = [];
  let failOnce = true;
  const request: typeof fetch = async (input, init) => {
    if (input === `/api/engine/buildout/${deal}`) return Response.json(buildout);
    assert.equal(input, `/api/engine/deals/${deal}/email-draft`);
    assert.equal(init?.method, "POST");
    const body = jsonObject.parse(JSON.parse(String(init.body)));
    posts.push(body);
    if (failOnce) {
      failOnce = false;
      return Response.json(
        { error: "draft_changed", reason: "recipient_blocked", hold_reason: "Vendor on hold" },
        { status: 409 },
      );
    }
    const saved: DealEmailDraftReceipt = {
      draft_id: draftId,
      conversation_id: "00000000-0000-4000-8000-000000000503",
      turn_id: draftId,
      version: 1,
      state: "pending",
      approved: false,
      mailbox_user_id: "00000000-0000-4000-8000-000000000504",
      target: { kind: "deal", id: deal },
      recipients: ["builder@example.test"],
      subject: String(body.subject),
      body: String(body.body),
      review_href: `/api/engine/doc/email-drafts/${draftId}`,
    };
    return Response.json(saved, { status: 201 });
  };

  const { window, document, render } = setup(t, request);
  await render();

  const details = document.querySelector("details");
  assert.ok(details);
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new window.Event("toggle"));
  });

  const missingBid = document.querySelector('section[aria-label="Missing-bid request · Example Builder"]');
  const estoppel = document.querySelector('section[aria-label="Estoppel request · Example Landlord"]');
  assert.ok(missingBid && estoppel);
  assert.doesNotMatch(document.body.textContent ?? "", /Drafts only|Nothing is sent/);
  assert.deepEqual(
    [...missingBid.querySelectorAll("button")].map((button) => button.textContent),
    ["Save mailbox draft", "Copy draft"],
  );
  assert.ok(missingBid.querySelector('a[href^="mailto:builder@example.test"]'));
  assert.deepEqual(
    [...estoppel.querySelectorAll("button")].map((button) => button.textContent),
    ["Copy draft"],
  );
  assert.ok(estoppel.querySelector('a[href^="mailto:?subject="]'));

  const saveButton = missingBid.querySelector("button");
  assert.ok(saveButton);
  await act(async () => {
    saveButton.click();
  });
  assert.equal(
    missingBid.querySelector('[role="status"]')?.textContent,
    "Can’t save draft. A recipient is on a do-not-contact hold (Vendor on hold).",
  );
  assert.equal(saveButton.disabled, false);

  await act(async () => {
    saveButton.click();
  });
  assert.equal(missingBid.querySelector('[role="status"]')?.textContent, "Draft saved to your mailbox.");
  assert.equal(saveButton.disabled, true);
  assert.equal(posts.length, 2);
  assert.equal(posts[0]?.source_kind, "buildout");
  assert.equal(posts[0]?.label, "Missing-bid request · Example Builder");
  assert.deepEqual(posts[0]?.recipients, ["builder@example.test"]);
  assert.equal(posts[0]?.idempotency_key, posts[1]?.idempotency_key);
});
