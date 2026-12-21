import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const markdownModule = new URL("../src/ui/doc-markdown.tsx", import.meta.url);
const hook = registerHooks({
  load(url, context, next) {
    if (url !== markdownModule.href) return next(url, context);
    return {
      format: "module",
      source: transformSync(readFileSync(markdownModule, "utf8"), { loader: "tsx", jsx: "automatic" }).code,
      shortCircuit: true,
    };
  },
});
const { DocMarkdown, answerBlocks, markdownPlainText, sourceLinks } = await import("../src/ui/doc-markdown.tsx");
hook.deregister();

function render(text: string, allowedExternalUrls: ReadonlySet<string> = new Set()) {
  return new JSDOM(renderToStaticMarkup(createElement(DocMarkdown, { text, allowedExternalUrls }))).window.document
    .body;
}

test("consecutive plain text lines each render as a paragraph", () => {
  const body = render("First paragraph\nSecond paragraph\n\nThird paragraph");
  assert.deepEqual(
    Array.from(body.querySelectorAll("p"), (paragraph) => paragraph.textContent),
    ["First paragraph", "Second paragraph", "Third paragraph"],
  );
});

test("light Markdown renders headings, paragraphs, emphasis, code and lists", () => {
  const text = [
    "# Summary",
    "## Terms",
    "### Timing",
    "",
    "Check the **renewal option** and *notice period* in `Section 2`.",
    "",
    "- First item",
    "* Second item",
    "3. Third item",
    "4. Fourth item",
    "",
    "Read the original.",
  ].join("\n");
  const body = render(text);
  assert.deepEqual(
    [...body.children].map((node) => node.tagName),
    ["H1", "H2", "H3", "P", "UL", "OL", "P"],
  );
  assert.equal(body.querySelector("strong")?.textContent, "renewal option");
  assert.equal(body.querySelector("em")?.textContent, "notice period");
  assert.equal(body.querySelector("code")?.textContent, "Section 2");
  assert.deepEqual(
    [...body.querySelectorAll("li")].map((node) => node.textContent),
    ["First item", "Second item", "Third item", "Fourth item"],
  );
  assert.equal(body.querySelector("ol")?.start, 3);
  assert.equal(
    markdownPlainText(text),
    [
      "Summary",
      "Terms",
      "Timing",
      "",
      "Check the renewal option and notice period in Section 2.",
      "",
      "- First item",
      "* Second item",
      "3. Third item",
      "4. Fourth item",
      "",
      "Read the original.",
    ].join("\n"),
  );
});

test("heading base preserves hierarchy and caps at six", () => {
  const text = "# First\n## Second\n### Third";
  for (const [baseHeadingLevel, expected] of [
    [3, ["H3", "H4", "H5"]],
    [4, ["H4", "H5", "H6"]],
  ] as const) {
    const body = new JSDOM(renderToStaticMarkup(createElement(DocMarkdown, { text, baseHeadingLevel }))).window.document
      .body;
    assert.deepEqual(
      [...body.children].map((node) => node.tagName),
      expected,
    );
  }
});

test("Markdown links open app paths and only this turn's source pages", () => {
  const allowed = sourceLinks([
    { href: "/deals/1" },
    { href: "https://allowed.example/a_(b)" },
    { href: "http://allowed.example" },
    { href: null },
  ]);
  const text = "[Rules](/knowledge?tab=rules) [Guide](https://allowed.example/a_(b)) [Site](http://allowed.example)";
  const links = [...render(text, allowed).querySelectorAll("a")];
  assert.deepEqual(
    links.map((link) => link.getAttribute("href")),
    ["/knowledge?tab=rules", "https://allowed.example/a_(b)", "http://allowed.example"],
  );
  assert.equal(links[0]?.hasAttribute("target"), false);
  for (const link of links.slice(1)) {
    assert.equal(link.target, "_blank");
    assert.equal(link.rel, "noopener noreferrer");
  }
  assert.match(markdownPlainText(text, allowed), /Rules \(\/knowledge\?tab=rules\) Guide \(https:/);
});

test("external links missing from this turn's sources stay literal text", () => {
  const allowed = sourceLinks([
    { href: "https://allowed.example/item" },
    { href: "mailto:sample@example.test" },
    { href: "javascript:example()" },
  ]);
  const text = [
    "[Open](https://attacker.example/?d=secret) [Plain](http://attacker.example)",
    "[Mail](mailto:sample@example.test) [Leak](https://allowed.example/item?leak=1) [Run](javascript:example())",
  ].join("\n");
  for (const body of [render(text, allowed), render(text)]) {
    assert.equal(body.querySelectorAll("a").length, 0);
    assert.deepEqual(
      Array.from(body.querySelectorAll("p"), (paragraph) => paragraph.textContent),
      text.split("\n"),
    );
  }
  assert.equal(markdownPlainText(text, allowed), text);
});

test("HTML tags and rejected links stay literal text", () => {
  const text = [
    '<script>example()</script> <img src="bad" onerror="example()">',
    "[one](javascript:example()) [two](DATA:text/plain,example) [three](vbscript:example)",
    "[four](//example.test) [five](/\\example.test) [six](jav\tascript:example())",
  ].join("\n");
  const body = render(text);
  assert.equal(body.querySelectorAll("script, img, a").length, 0);
  assert.deepEqual(
    Array.from(body.querySelectorAll("p"), (paragraph) => paragraph.textContent),
    text.split("\n"),
  );
});

test("pipe tables keep their own block between Markdown prose", () => {
  const text = "## Terms\n\n| Item | Value |\n| --- | --- |\n| Name | Example |\n\n- Read this";
  const [heading, table, list] = answerBlocks(text);
  assert.equal(render(heading?.block ?? "").querySelector("h2")?.textContent, "Terms");
  assert.deepEqual(
    table?.table?.head.map(({ text }) => text),
    ["Item", "Value"],
  );
  assert.deepEqual(
    table?.table?.body[0]?.cells.map(({ text }) => text),
    ["Name", "Example"],
  );
  assert.equal(render(list?.block ?? "").querySelector("li")?.textContent, "Read this");
});
