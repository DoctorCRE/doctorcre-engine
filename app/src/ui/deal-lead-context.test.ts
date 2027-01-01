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
  renderToStaticMarkup(
    createElement(DealLeadContext, { before_deal, radar_matches, fold: () => ({ open: true, toggle() {} }) }),
  );

test("lead history is one flat panel of short highlights, files and research", () => {
  const { document } = new JSDOM(markup(history)).window;
  assert.equal(document.querySelector("details"), null);
  const section = document.querySelector('section[aria-label="Lead history"]');
  assert.equal(section?.querySelector("h2")?.textContent, "Lead history");
  const highlights = [...(section?.querySelectorAll("li") ?? [])].map((item) => item.textContent);
  assert.deepEqual(highlights.slice(0, 3), [
    "Example introductionEmail · Jan 5, 2025",
    "Example first callCall · Jan 5, 2025",
    "Example first meetingMeeting · Jan 5, 2025",
  ]);
  const text = section?.textContent ?? "";
  for (const hidden of ["Example email text", "Example shared note"]) assert.doesNotMatch(text, new RegExp(hidden));
  assert.match(text, /Example undated research/);
  const links = [...document.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]);
  assert.deepEqual(links, [
    ["Example intake.pdf", "/api/engine/documents/5"],
    ["Example registry", "https://registry.example.test/6"],
  ]);
  assert.doesNotMatch(document.body.textContent ?? "", /Territory Radar/);
});

test("highlights drop record tags, file paths, recording notes and markdown and stay one short line", () => {
  const long = `Example site walk ${"with the sample tenant ".repeat(10)}`;
  const recording =
    "Recording transcribed locally (example model); transcript held 0600 at ~/Recordings/2025.01.05-0900/.";
  const { document } = new JSDOM(
    markup({
      activities: [
        {
          id: "1",
          kind: "call",
          summary: `Example intro call (L-214). ${recording}\n\n## Next\n- [ ] **Send** the \`Notes/example.md\` list`,
          occurred_at: oldDate,
          body: null,
        },
        {
          id: "2",
          kind: "note",
          summary: recording,
          occurred_at: oldDate,
          body: "Example follow-up [Dr. Example, L-9]",
        },
        { id: "3", kind: "meeting", summary: long, occurred_at: oldDate, body: null },
      ],
      documents: [],
      research: [
        {
          id: "4",
          summary: "Example permit on AL-59, same as registry L-77 (Prospects/example.md)",
          source_name: "Example registry",
          date: null,
          source_url: null,
        },
      ],
    }),
  ).window;
  const titles = [...document.querySelectorAll(".v2-row-title, .v2-card-title")].map((node) => node.textContent ?? "");
  assert.deepEqual(titles.slice(0, 2), ["Example intro call. · Next · Send the list", "Example follow-up"]);
  assert.equal(titles[3], "Example permit on AL-59, same as");
  const capped = titles[2] ?? "";
  assert.ok(capped.length <= 140, capped);
  assert.match(capped, /^Example site walk with the sample tenant .*…$/);
  assert.doesNotMatch(
    document.body.textContent ?? "",
    /\bL-\d|\.md|Recording transcribed|Recordings|0600|\*\*|##|\[ \]/,
  );
});

test("highlights keep the event and drop how an import matched it", () => {
  const inferred =
    "INFERRED TOUCH from the local Apple Calendar, not self-reported. Evidence: calendar event with attendee visitor@example.test. Confidence: high.";
  const matched =
    "Backfilled January 9, 2025 from the sample calendar. DETERMINISTIC MATCH ON ATTENDEE EMAIL, not a name guess.\n\nInformation still missing\nWhat was discussed.";
  const activity = { kind: "meeting" as const, occurred_at: oldDate, body: null };
  const { document } = new JSDOM(
    markup({
      activities: [
        { ...activity, id: "1", summary: `Example site visit\n\n${inferred}` },
        { ...activity, id: "2", summary: `Example tour\n\n${matched}` },
        {
          ...activity,
          id: "3",
          summary:
            "Calendar meeting with Example Visitor — recovered from Joe's sample calendar history\n\nBackfilled January 10, 2025 from the sample calendar. Matched on attendee EMAIL.",
        },
      ],
      documents: [],
      research: [],
    }),
  ).window;
  assert.deepEqual(
    [...document.querySelectorAll("li")].map((item) => item.textContent),
    [
      "Example site visitMeeting · Jan 5, 2025",
      "Example tourMeeting · Jan 5, 2025",
      "Calendar meeting with Example VisitorMeeting · Jan 5, 2025",
    ],
  );
});

test("lead history with nothing left after cleanup adds no markup", () => {
  const tag = "Recording transcribed locally (example model); transcript held 0600 at ~/Recordings/2025.01.05-0900/";
  assert.equal(
    markup({
      activities: [{ id: "1", kind: "call", summary: "(L-1)", occurred_at: oldDate, body: tag }],
      documents: [],
      research: [{ id: "2", summary: " (L-2) ", source_name: "Example registry", date: null, source_url: null }],
    }),
    "",
  );
});

test("Radar matches show the development, stage, date, source and both links", () => {
  const { document } = new JSDOM(markup(undefined, [radar])).window;
  assert.match(document.body.textContent ?? "", /Territory Radar.*Example Dental Clinic.*Permitted.*Jan 5, 2025/);
  assert.equal(document.querySelector('a[href="/territory-radar?view=all&item=8"]')?.textContent, radar.title);
  assert.equal(
    document.querySelector('a[href="https://planning.example.test/clinic"]')?.textContent,
    radar.source_name,
  );
  assert.doesNotMatch(document.body.textContent ?? "", /Lead history/);
});

test("empty or omitted collections add no markup", () => {
  assert.equal(markup(), "");
  assert.equal(markup({ activities: [], documents: [], research: [] }, []), "");
});
