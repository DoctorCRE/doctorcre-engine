import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { type ComponentType, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

type Source = { ref: { kind: string; id: string }; label: string; href: string };
const bundle = await build({
  stdin: {
    contents: `
      export { conversationDetail } from "../src/ui/doc-chat-schemas.ts";
      export { Sources } from "../src/ui/doc-chat-display.tsx";
    `,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
  },
  bundle: true,
  write: false,
  format: "esm",
  define: { "process.env.NODE_ENV": '"production"' },
});

const dom = new JSDOM();
const code = bundle.outputFiles[0]?.contents;
assert.ok(code);
// The bundled data URL has no static module type.
const { conversationDetail, Sources } = (await import(
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
)) as {
  conversationDetail: { parse(value: unknown): { turns: { answer: { sources: Source[] } | null }[] } };
  Sources: ComponentType<{ sources: Source[]; matches: boolean; comparisonPicks: undefined }>;
};

const id = "11111111-1111-4111-8111-111111111111";
const created_at = "2030-02-01T00:00:00Z";

function render(sources: Source[]) {
  const {
    turns: [turn],
  } = conversationDetail.parse({
    conversation: { id, title: "Example record sources", created_at },
    turns: [
      {
        id,
        position: 1,
        created_at,
        question: "What records did you use?",
        idempotency_key: id,
        context: null,
        draft_review: null,
        state: "answered",
        answer: { kind: "answer", text: null, sources, proposal: null, visuals: [] },
        confirmation: null,
        waiting_reason: null,
      },
    ],
  });
  assert.ok(turn?.answer);
  const markup = renderToStaticMarkup(
    createElement(Sources, {
      sources: turn.answer.sources,
      matches: false,
      comparisonPicks: undefined,
    }),
  );
  dom.window.document.body.innerHTML = markup;
  return dom.window.document.querySelector('[aria-label="Sources"]');
}

const meeting = {
  ref: { kind: "meeting", id },
  href: "/calendar?view=list&day=2030-02-01&kind=meeting",
  label: "Example calendar meeting",
};

test("Doc renders a full-size meeting source beside stored record sources", () => {
  const prior = [
    { kind: "deal", href: `/deals?deal=${id}` },
    { kind: "lead", href: `/leads?lead=${id}` },
    { kind: "client", href: `/clients?client=${id}` },
    { kind: "vendor", href: `/vendors?vendor=${id}` },
    { kind: "document", href: `/deals?deal=${id}&document=${id}&extraction=${id}&page=1` },
    { kind: "knowledge", href: `/api/engine/knowledge/${id}/1` },
  ];
  const chips = render([meeting, ...prior.map(({ kind, href }) => ({ ref: { kind, id }, label: kind, href }))]);
  assert.ok(chips);
  assert.ok(chips.classList.contains("doc-chat__sources"));
  const links = [...chips.querySelectorAll("a")];
  assert.deepEqual(
    links.map((link) => [link.textContent, link.getAttribute("href")]),
    [
      [meeting.label, meeting.href],
      ...prior.slice(0, -1).map(({ kind, href }) => [kind, href]),
      ["knowledge", `/knowledge?item=${id}&version=1`],
    ],
  );
  assert.equal(links[0]?.style.minBlockSize, "44px");
  assert.equal(links[0]?.style.minInlineSize, "44px");
  assert.ok(links[0]?.querySelector("svg path")?.getAttribute("d"));
  for (const link of links.slice(1)) assert.equal(link.style.minBlockSize, "");
});

test("Doc keeps the title visible when a meeting source has an invalid calendar link", () => {
  for (const href of [
    "//example.test/calendar?view=list&day=2030-02-01&kind=meeting",
    "/calendar?view=list&day=2030-02-31&kind=meeting",
    "/calendar?view=list&day=2030-02-01&kind=meeting&owner=dell",
    "/deals",
  ]) {
    const chips = render([{ ...meeting, href }]);
    assert.equal(chips?.textContent, meeting.label);
    assert.equal(chips?.querySelector("a"), null);
  }
});
