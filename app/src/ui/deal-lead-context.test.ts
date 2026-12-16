/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DealLeadHistory, DealRadarMatch } from "../../../shared/deals.ts";

const compiled = await build({
  entryPoints: [new URL("./deal-lead-context.tsx", import.meta.url).pathname],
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
// The CommonJS exports come from the esbuild entry point above.
const { DealLeadContext } = moduleBag.exports as typeof import("./deal-lead-context.tsx");

const oldDate = "2025-01-05T18:00:00.000Z";
const history: DealLeadHistory = {
  activities: [
    { id: "1", kind: "email", summary: "Example introduction", occurred_at: oldDate, body: "Example email text" },
    { id: "2", kind: "call", summary: "Example first call", occurred_at: oldDate, body: null },
    { id: "3", kind: "meeting", summary: "Example first meeting", occurred_at: oldDate, body: null },
    { id: "4", kind: "note", summary: "Example shared note", occurred_at: oldDate, body: null },
  ],
  documents: [{ id: "5", name: "Example intake.pdf", href: "/api/engine/documents/5" }],
  research: [
    {
      id: "6",
      summary: "Example license issued",
      source_name: "Example registry",
      date: "2025-01-05",
      source_url: "https://registry.example.test/6",
    },
    {
      id: "7",
      summary: "Example undated research",
      source_name: "Example registry",
      date: null,
      source_url: "javascript:alert(1)",
    },
  ],
};
const radar: DealRadarMatch = {
  id: "8",
  title: "Example Dental Clinic",
  stage: "permitted",
  source_name: "Example Planning Office",
  date: oldDate,
  source_url: "https://planning.example.test/clinic",
  href: "/territory-radar?view=all&item=8",
};

const markup = (before_deal?: DealLeadHistory, radar_matches?: DealRadarMatch[]) =>
  renderToStaticMarkup(createElement(DealLeadContext, { before_deal, radar_matches }));

test("earlier activity, downloads and research are grouped under From before this deal", () => {
  const { document } = new JSDOM(markup(history)).window;
  const section = document.querySelector("details");
  assert.equal(section?.querySelector("summary")?.textContent, "From before this deal");
  for (const text of [
    "Example introduction",
    "Example email text",
    "Example first call",
    "Example first meeting",
    "Example shared note",
    "Example undated research",
  ])
    assert.ok(section?.textContent?.includes(text), text);
  const links = [...document.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]);
  assert.deepEqual(links, [
    ["Example intake.pdf", "/api/engine/documents/5"],
    ["Example registry", "https://registry.example.test/6"],
  ]);
  assert.doesNotMatch(document.body.textContent ?? "", /Territory Radar/);
});

test("Radar matches show the development, stage, date, source and both links", () => {
  const { document } = new JSDOM(markup(undefined, [radar])).window;
  assert.match(document.body.textContent ?? "", /Territory Radar.*Example Dental Clinic.*Permitted.*Jan 5, 2025/);
  assert.equal(document.querySelector('a[href="/territory-radar?view=all&item=8"]')?.textContent, radar.title);
  assert.equal(
    document.querySelector('a[href="https://planning.example.test/clinic"]')?.textContent,
    radar.source_name,
  );
  assert.doesNotMatch(document.body.textContent ?? "", /From before this deal/);
});

test("empty or omitted collections add no markup", () => {
  assert.equal(markup(), "");
  assert.equal(markup({ activities: [], documents: [], research: [] }, []), "");
});
