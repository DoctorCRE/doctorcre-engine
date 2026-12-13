/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PlanClosingRoom } from "../../../shared/deals.ts";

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
const { ClosingRoomSection, mailHref } = moduleBag.exports as RoomModule;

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

const render = (value: PlanClosingRoom | undefined) =>
  new JSDOM(renderToStaticMarkup(createElement(ClosingRoomSection, { room: value }))).window.document;

test("plans read before the closing room render nothing", () => {
  assert.equal(renderToStaticMarkup(createElement(ClosingRoomSection, { room: undefined })), "");
});

test("the closing room starts folded with the won blocker and payment change in its heading", () => {
  const document = render(room);
  const details = document.querySelector("details.closing-room");
  assert.ok(details);
  assert.equal(details.hasAttribute("open"), false);
  assert.equal(
    document.querySelector("summary")?.textContent,
    "Closing room · Unsigned closing statement — cannot mark deal won · Payment instructions changed. Verify by phone.",
  );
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
  assert.equal(document.querySelector("summary")?.textContent, "Closing room");
  assert.match(
    document.body.textContent ?? "",
    /Payment instructions appear in 1 source\. Confirm any wire by phone at a number already on file\./,
  );
});
