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
const { DocMarkdown, answerBlocks, markdownPlainText } = await import("../src/ui/doc-markdown.tsx");
hook.deregister();

function render(text: string) {
  return new JSDOM(renderToStaticMarkup(createElement(DocMarkdown, { text }))).window.document.body;
}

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

test("Markdown links allow web, mail and root-relative destinations", () => {
  const text =
    "[Rules](/knowledge?tab=rules) [Guide](https://example.test/a_(b)) [Site](http://example.test) [Mail](mailto:sample@example.test)";
  const links = [...render(text).querySelectorAll("a")];
  assert.deepEqual(
    links.map((link) => link.getAttribute("href")),
    ["/knowledge?tab=rules", "https://example.test/a_(b)", "http://example.test", "mailto:sample@example.test"],
  );
  assert.equal(links[0]?.hasAttribute("target"), false);
  for (const link of links.slice(1)) {
    assert.equal(link.target, "_blank");
    assert.equal(link.rel, "noopener noreferrer");
  }
  assert.match(markdownPlainText(text), /Rules \(\/knowledge\?tab=rules\)/);
});

test("HTML tags and rejected links stay literal text", () => {
  const text = [
    '<script>example()</script> <img src="bad" onerror="example()">',
    "[one](javascript:example()) [two](DATA:text/plain,example) [three](vbscript:example)",
    "[four](//example.test) [five](/\\example.test) [six](jav\tascript:example())",
  ].join("\n");
  const body = render(text);
  assert.equal(body.querySelectorAll("script, img, a").length, 0);
  assert.equal(body.textContent, text);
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
