import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Leads and Settings hold the same flat-colour, full-ring rules as the frozen primitives, and use type tokens only.
const edge = /\bborder-(?:top|bottom|left|right|(?:inline|block)-(?:start|end))\b/;
const accent = /--(?:accent|focus|status-|tag-mark|ok\b|warn\b|danger\b|info\b|hold\b)/;
const rawColor = /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(/i;
const typeToken = /^var\(--font-size-(?:small|body|title|figure)\)$/;

for (const path of ["leads.css", "lead-management.css", "settings.css"]) {
  test(`${path} keeps v2's flat colour, type ramp and full state rings`, async () => {
    const css = (await readFile(new URL(`../css/${path}`, import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /\b(?:repeating-)?(?:linear|radial|conic)-gradient\(/i);
    for (const [, property, value] of css.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)/gm)) {
      if (!property || !value) continue;
      assert.doesNotMatch(value, rawColor, `${path}: ${property}: ${value}`);
      if (edge.test(property)) assert.doesNotMatch(value, accent, `${path}: ${property}: ${value}`);
      if (property === "box-shadow" && accent.test(value)) {
        assert.match(value, /^(?:inset\s+)?0\s+0\s+0\s+/, `${path}: ${property}: ${value}`);
      }
      if (property === "font-size") assert.match(value.trim(), typeToken, `${path}: font-size: ${value}`);
    }
    for (const [, selector, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!selector || !declarations) continue;
      if (/:hover(?:[^,{}]*\s+[^,{}]*|[^,{}]*[>+~][^,{}]*)$/.test(selector.trim())) {
        assert.doesNotMatch(declarations, /\b(?:display|visibility|opacity)\s*:/, selector.trim());
      }
    }
  });
}
