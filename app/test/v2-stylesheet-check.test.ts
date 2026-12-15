import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const paths = ["tokens.css", "primitives.css", "app-shell.css", "record-panel.css"];
const edge = /\bborder-(?:top|bottom|left|right|(?:inline|block)-(?:start|end))\b/;
const accent = /--(?:accent|focus|status-|tag-mark|ok\b|warn\b|danger\b|info\b|hold\b)/;
const rawColor = /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(/i;
const gradient = /\b(?:repeating-)?(?:linear|radial|conic)-gradient\(/i;
const daylightTokens = new Set(["--surface-daylight", "--surface-rail-glow"]);
const ramp = new Set([12, 13, 14, 16, 18, 24]);

for (const path of paths) {
  test(`${path} uses the v2 type ramp, palette tokens and full state rings`, async () => {
    const css = (await readFile(new URL(`../css/${path}`, import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, property, value] of css.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)/gm)) {
      if (!property || !value) continue;
      if (path !== "tokens.css" || !daylightTokens.has(property)) {
        assert.doesNotMatch(value, gradient, `${path}: ${property}: ${value}`);
      }
      if (edge.test(property)) {
        assert.doesNotMatch(value, accent, `${path}: ${property}: ${value}`);
        assert.doesNotMatch(value, rawColor, `${path}: ${property}: ${value}`);
      }
      if (property === "box-shadow" && accent.test(value)) {
        assert.match(value, /^(?:inset\s+)?0\s+0\s+0\s+/, `${path}: ${property}: ${value}`);
      }
      if (path !== "tokens.css" && /^(?:background(?:-color)?|color|outline(?:-color)?|fill|stroke)$/.test(property)) {
        assert.doesNotMatch(value, rawColor, `${path}: ${property}: ${value}`);
      }
      if (/^(?:font|font-size|--font-size-(?:small|body|title|figure))$/.test(property)) {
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

test("primitive state lists never outrank a variant such as the primary button", async () => {
  const css = (await readFile(new URL("../css/primitives.css", import.meta.url), "utf8")).replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  // `:is()` takes its most specific argument, so one `.v2-chip button` lifts every listed primitive above `.v2-btn--primary`.
  for (const [, list] of css.matchAll(/:is\(((?:[^()]|\([^()]*\))*)\)/g)) {
    for (const argument of (list ?? "").split(",")) {
      const outer = argument.replace(/:(?:where|not)\([^()]*\)/g, "").trim();
      assert.doesNotMatch(outer, /[\s>+~]/, `:is(${list}) widens specificity through "${argument.trim()}"`);
    }
  }
});
