import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const sheets = [
  "pipeline.css",
  "deal-activity.css",
  "deal-clause-comments.css",
  "deal-client-portal.css",
  "deal-command-center.css",
  "deal-documents.css",
  "deal-field-history.css",
  "deal-items.css",
  "deal-next-steps.css",
  "deal-overview.css",
  "deal-path.css",
  "deal-timeline.css",
  "deal-tours.css",
  "timeline.css",
  "correspondence.css",
  "search-page.css",
  "settings.css",
  "date-reminder-settings.css",
];
const edge = /\bborder-(?:top|bottom|left|right|(?:inline|block)-(?:start|end))\b/;
const accent = /--(?:accent|focus|tag-mark|ok|warn|danger|info|hold|tone|edge|phase)\b/;
const rawColor = /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(|:\s*(?:white|black)\b/i;
const legacy =
  /var\(--(?:surface-\d|ground|hairline(?:-strong|-width)?|fg|fg-muted|fg-quiet|font-size-\d|status-(?:ok|warn|danger|info|hold)(?:-ink)?|placeholder|field-border|focus-ring|focus-width|shadow-overlay|shadow-raised|line-height-heading|duration-fast)\)/;
const ramp = /var\(--font-size-(?:small|body|title|figure)\)/;

for (const sheet of sheets) {
  test(`${sheet} draws only with v2 tokens, the four type sizes and full-perimeter state`, async () => {
    const css = (await readFile(new URL(`../css/${sheet}`, import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /\b(?:repeating-)?(?:linear|radial|conic)-gradient\(/i, `${sheet}: gradient`);
    assert.doesNotMatch(css, legacy, `${sheet}: a previous-layout token`);
    for (const [, property = "", value = ""] of css.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)/gm)) {
      const declaration = `${sheet}: ${property}: ${value.trim()}`;
      assert.doesNotMatch(`:${value}`, rawColor, declaration);
      if (edge.test(property)) assert.doesNotMatch(value, accent, declaration);
      if (property === "box-shadow" && accent.test(value))
        assert.match(value, /^(?:inset\s+)?0\s+0\s+0\s+/, declaration);
      if (property === "font-size")
        assert.match(value.trim(), new RegExp(`^(?:inherit|0|${ramp.source})$`), declaration);
      if (property === "font" && value.trim() !== "inherit") assert.match(value, ramp, declaration);
    }
    for (const [, selector = "", declarations = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/:hover(?:[^,{}]*\s+[^,{}]*|[^,{}]*[>+~][^,{}]*)$/.test(selector.trim())) {
        assert.doesNotMatch(declarations, /\b(?:display|visibility|opacity)\s*:/, `${sheet}: ${selector.trim()}`);
      }
    }
  });
}
