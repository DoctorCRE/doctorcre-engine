import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const edge = /\bborder-(?:top|bottom|left|right|(?:inline|block)-(?:start|end))\b/;
const accent = /--(?:accent|focus|tag-mark|ok|warn|danger|info|hold|data-\d)\b/;
const rawColor = /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(|:\s*(?:white|black)\b/i;
const legacy = /var\(--(?:surface-\d|ground|hairline[\w-]*|fg|fg-muted|fg-quiet|font-size-\d|status-[a-z-]+|data-\d)\)/;
const ramp = /var\(--font-size-(?:small|body|title|figure)\)/;

test("relationship-network.css draws only with v2 tokens, the four type sizes and full-perimeter state", async () => {
  const css = (await readFile(new URL("../css/relationship-network.css", import.meta.url), "utf8")).replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  assert.doesNotMatch(css, /\b(?:repeating-)?(?:linear|radial|conic)-gradient\(/i, "gradient");
  assert.doesNotMatch(css, legacy, "a previous-layout or data-hue token");
  for (const [, property = "", value = ""] of css.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)/gm)) {
    const declaration = `${property}: ${value.trim()}`;
    assert.doesNotMatch(`:${value}`, rawColor, declaration);
    if (edge.test(property)) assert.doesNotMatch(value, accent, declaration);
    if (property === "box-shadow" && accent.test(value)) assert.match(value, /^(?:inset\s+)?0\s+0\s+0\s+/, declaration);
    if (property === "font-size") assert.match(value.trim(), new RegExp(`^(?:inherit|${ramp.source})$`), declaration);
    if (property === "font" && value.trim() !== "inherit") assert.match(value, ramp, declaration);
  }
  for (const [, selector = "", declarations = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/:hover(?:[^,{}]*\s+[^,{}]*|[^,{}]*[>+~][^,{}]*)$/.test(selector.trim())) {
      assert.doesNotMatch(declarations, /\b(?:display|visibility|opacity)\s*:/, selector.trim());
    }
  }
});
