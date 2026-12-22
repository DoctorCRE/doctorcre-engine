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
import type { DealEmailDraftReceipt, PlanClosingRoom } from "../../../shared/deals.ts";

const jsonObject = z.record(z.string(), z.unknown());

type RoomModule = typeof import("./closing-room.tsx");

const compiled = await build({
  entryPoints: [new URL("./closing-room.tsx", import.meta.url).pathname],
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
// Built directly from app/src/ui/closing-room.tsx in this checkout.
const { ClosingRoom, mailHref } = moduleBag.exports as RoomModule;

const room: PlanClosingRoom = {
  readiness: [
    { key: "attorney", label: "Attorney", state: "ready", detail: "Example Counsel · counsel@example.test" },
    { key: "title", label: "Title contact", state: "missing", detail: "No title contact on file." },
  ],
  closing_statement: {
    state: "unsigned",
    document: {
      id: "statement",
      name: "Example closing statement",
      kind: "other",
      version: 1,
      signature: "unsigned",
      reason: "a signature line is blank",
    },
    blocks_won: true,
    message: "Unsigned closing statement — cannot mark deal won",
  },
  final_agreements: [
    {
      id: "psa",
      name: "Example purchase agreement",
      kind: "other",
      version: 2,
      signature: "signed",
      reason: "the page text carries a signature mark",
    },
  ],
  dates: [{ id: "d1", label: "Closing", on: "2027-01-15", status: "confirmed" }],
  conditions: ["Order the survey · due 2027-01-03"],
  questions: ["Is an estoppel certificate required before closing, and who is collecting it?"],
  payment: {
    alerts: [
      {
        kind: "changed",
        summary:
          'Changed payment instructions in the email "Updated wire instructions". Call the sender at a number already on file before any money moves.',
        sources: ['the email "Updated wire instructions"'],
      },
    ],
    mentions: 2,
    unreadable: [{ id: "scan", name: "Example escrow letter", reason: "no page has readable text" }],
  },
  packets: {
    closing: {
      to: "Example Counsel",
      emails: ["counsel@example.test"],
      subject: "Example Clinic: closing coordination",
      body: "Hello,\n\nHere is where closing stands.",
    },
    documents: {
      to: "Example Client",
      emails: [],
      subject: "Example Clinic: final documents",
      body: "Hello,\n\n- Example purchase agreement · Other · version 2 · Signed",
    },
  },
};

const render = (value: PlanClosingRoom) =>
  new JSDOM(renderToStaticMarkup(createElement(ClosingRoom, { room: value }))).window.document;

test("the closing room shows the won blocker and payment change first", () => {
  const document = render(room);
  const alert = document.querySelector('[role="alert"]')?.textContent ?? "";
  assert.match(alert, /Unsigned closing statement — cannot mark deal won\./);
  assert.match(alert, /Changed payment instructions · Changed payment instructions in the email/);
  assert.match(
    document.querySelector('[role="note"]')?.textContent ?? "",
    /Example escrow letter · no page has readable text/,
  );
  assert.deepEqual(
    [...document.querySelectorAll("li[data-state]")].map((item) => item.getAttribute("data-state")),
    ["ready", "missing"],
  );
});

test("the closing and document packets are separate drafts with copy and mail links only", () => {
  const document = render(room);
  const packets = [...document.querySelectorAll("section")].map((section) => section.getAttribute("aria-label"));
  assert.deepEqual(packets, ["Closing coordination packet", "Document handoff packet"]);
  assert.equal(document.querySelectorAll("form").length, 0);
  assert.deepEqual(
    [...document.querySelectorAll("button")].map((button) => button.textContent),
    ["Copy", "Copy"],
  );
  assert.deepEqual(
    [...document.querySelectorAll("a")].map((link) => link.getAttribute("href")),
    [mailHref(room.packets.closing), mailHref(room.packets.documents)],
  );
  assert.equal(
    mailHref(room.packets.closing),
    "mailto:counsel@example.test?subject=Example%20Clinic%3A%20closing%20coordination&body=Hello%2C%0A%0AHere%20is%20where%20closing%20stands.",
  );
  assert.match(
    document.body.textContent ?? "",
    /Nothing is sent, signed, shared or closed from here\. A partner does each step by hand\./,
  );
});

test("a signed closing statement with consistent payment instructions shows only a callback reminder", () => {
  const document = render({
    ...room,
    closing_statement: {
      ...room.closing_statement,
      state: "signed",
      blocks_won: false,
      message: "Signed closing statement filed.",
    },
    payment: { alerts: [], mentions: 1, unreadable: [] },
  });
  assert.equal(document.querySelector('[role="alert"]'), null);
  assert.match(
    document.body.textContent ?? "",
    /Payment instructions appear in 1 source\. Confirm any wire by phone at a number already on file\./,
  );
});

function mountClosingRoom(t: TestContext, value: PlanClosingRoom, deal: string, request: typeof fetch) {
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
    render: () => act(() => root.render(createElement(ClosingRoom, { room: value, deal, request }))),
  };
}

test("closing room saves a mailbox draft when recipients exist, omits save without emails, and keeps fallbacks", async (t) => {
  const deal = "00000000-0000-4000-8000-000000000301";
  const draftId = "00000000-0000-4000-8000-000000000302";
  const posts: Array<Record<string, unknown>> = [];
  let failBlocked = true;
  const request: typeof fetch = async (input, init) => {
    assert.equal(input, `/api/engine/deals/${deal}/email-draft`);
    assert.equal(init?.method, "POST");
    const raw = init?.body;
    assert.ok(typeof raw === "string");
    const body = jsonObject.parse(JSON.parse(raw));
    posts.push(body);
    if (failBlocked) {
      failBlocked = false;
      return Response.json(
        { error: "draft_changed", reason: "recipient_blocked", hold_reason: "Client asked not to email" },
        { status: 409 },
      );
    }
    const saved: DealEmailDraftReceipt = {
      draft_id: draftId,
      conversation_id: "00000000-0000-4000-8000-000000000303",
      turn_id: draftId,
      version: 1,
      state: "pending",
      approved: false,
      mailbox_user_id: "00000000-0000-4000-8000-000000000304",
      target: { kind: "deal", id: deal },
      recipients: ["counsel@example.test"],
      subject: room.packets.closing.subject,
      body: room.packets.closing.body,
      review_href: `/api/engine/doc/email-drafts/${draftId}`,
    };
    return Response.json(saved, { status: 201 });
  };

  const { document, render: mount } = mountClosingRoom(t, room, deal, request);
  await mount();

  const closingSection = document.querySelector('section[aria-label="Closing coordination packet"]');
  const docsSection = document.querySelector('section[aria-label="Document handoff packet"]');
  assert.ok(closingSection && docsSection);
  assert.deepEqual(
    [...closingSection.querySelectorAll("button")].map((button) => button.textContent),
    ["Save mailbox draft", "Copy"],
  );
  assert.equal(closingSection.querySelector("a")?.getAttribute("href"), mailHref(room.packets.closing));
  assert.deepEqual(
    [...docsSection.querySelectorAll("button")].map((button) => button.textContent),
    ["Copy"],
  );
  assert.equal(docsSection.querySelector("a")?.getAttribute("href"), mailHref(room.packets.documents));

  const saveButton = closingSection.querySelector("button");
  assert.ok(saveButton);
  await act(async () => {
    saveButton.click();
  });
  assert.equal(
    closingSection.querySelector('[role="status"]')?.textContent,
    "Can’t save draft. A recipient is on a do-not-contact hold (Client asked not to email).",
  );
  assert.equal(saveButton.disabled, false);

  await act(async () => {
    saveButton.click();
  });
  assert.equal(closingSection.querySelector('[role="status"]')?.textContent, "Draft saved to your mailbox.");
  assert.equal(saveButton.disabled, true);
  assert.equal(posts.length, 2);
  assert.equal(posts[0]?.source_kind, "closing_room");
  assert.equal(posts[0]?.label, "Closing coordination packet");
  assert.deepEqual(posts[0]?.recipients, ["counsel@example.test"]);
  assert.equal(posts[0]?.idempotency_key, posts[1]?.idempotency_key);
});
