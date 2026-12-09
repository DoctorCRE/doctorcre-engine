import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const paths = [
  "clients-directory.css",
  "vendors-category.css",
  "vendors-overview.css",
  "workspace-business.css",
  "business-workspace.css",
  "workspace.css",
];
const edge = /\bborder-(?:top|bottom|left|right|(?:inline|block)-(?:start|end))\b/;
const accent = /--(?:accent|focus|status-|tag-mark|ok\b|warn\b|danger\b|info\b|hold\b|rel\b)/;
const rawColor = /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(/i;
const ramp = new Set([12, 13, 14, 16, 18, 24]);

for (const path of paths) {
  test(`${path} keeps the Clients and Vendors screens flat, on the type ramp and without hover-only controls`, async () => {
    const css = (await readFile(new URL(`../css/${path}`, import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /\b(?:repeating-)?(?:linear|radial|conic)-gradient\(/i);
    assert.doesNotMatch(css, /--font-size-[1-5]\b/, `${path}: use --font-size-small, -body, -title or -figure`);
    assert.doesNotMatch(css, rawColor, `${path}: use a colour token`);
    for (const [, property, value] of css.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)/gm)) {
      if (!property || !value) continue;
      if (edge.test(property)) assert.doesNotMatch(value, accent, `${path}: ${property}: ${value}`);
      if (/^(?:font|font-size)$/.test(property)) {
        for (const [, size, unit] of value.matchAll(/(?:^|\s)([\d.]+)(px|rem|em)(?=\/|\s|$)/g)) {
          assert.equal(unit, "px", `${path}: use a type token for ${value}`);
          assert.ok(ramp.has(Number(size)), `${path}: ${size}px is off the type ramp`);
        }
      }
    }
    for (const [, selector, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!selector || !declarations) continue;
      if (/:hover(?:[^,{}]*\s+[^,{}]*|[^,{}]*[>+~][^,{}]*)$/.test(selector.trim())) {
        assert.doesNotMatch(declarations, /\b(?:display|visibility|opacity)\s*:/, selector.trim());
      }
    }
  });
}
