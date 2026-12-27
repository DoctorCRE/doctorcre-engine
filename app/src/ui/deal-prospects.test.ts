/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act } from "react";
import { authorLabel } from "./js/client.ts";

type ProspectsModule = typeof import("./deal-prospects.tsx");

const compiled = await build({
  entryPoints: [new URL("./deal-prospects.tsx", import.meta.url).pathname],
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
// Built directly from app/src/ui/deal-prospects.tsx in this checkout.
const { mountDroppedProspect } = moduleBag.exports as ProspectsModule;

test("prospect notes omit the author and separator when authorLabel is empty", async (t) => {
  const { window } = new JSDOM("<!doctype html><body></body>", { url: "https://example.test/monday-review" });
  const prior = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    Element: window.Element,
    Event: window.Event,
    CustomEvent: window.CustomEvent,
    navigator: window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    prior.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  t.after(() => {
    for (const [key, desc] of prior) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
    window.close();
  });

  const partyId = "00000000-0000-4000-8000-000000000401";
  const detail = {
    party_id: partyId,
    name: "Example Prospect",
    how_found: "referral",
    owner: "joe",
    needs_attention: false,
    change_id: 1,
    follow_ups: [],
    latest_note: null,
    state: "active",
    notes: [
      { activity_id: "n-old", by: "old_system", at: "2026-01-02T15:00:00Z", summary: "Imported note" },
      { activity_id: "n-doc", by: "agent", at: "2026-01-03T15:00:00Z", summary: "Doc note" },
    ],
  };

  await act(async () => {
    mountDroppedProspect(document.body, {
      id: partyId,
      request: async () => Response.json(detail),
      authorLabel,
      returnTo: "/monday-review",
    });
  });

  const items = [...document.querySelectorAll("ul li")];
  assert.equal(items.length, 2);
  const oldLine = items[0]?.firstChild?.textContent ?? "";
  assert.doesNotMatch(oldLine, /^\s*·/);
  assert.match(oldLine, /^Fri, Jan 2/);
  const docLine = items[1]?.firstChild?.textContent ?? "";
  assert.match(docLine, /^Written by Doc · Sat, Jan 3/);
});
