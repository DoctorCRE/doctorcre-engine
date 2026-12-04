import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { BIVARIATE_CELLS, BIVARIATE_GRID, classifyBivariateCell } from "../src/ui/bivariate-palette.ts";

test("relative volume uses inclusive thirds and keeps small counts distinct", () => {
  const cases: [number, number, (typeof BIVARIATE_CELLS)[number]][] = [
    [0, 9, "a1"],
    [1, 0, "a1"],
    [1, 1, "a1"],
    [1, 2, "a1"],
    [2, 2, "a2"],
    [3, 2, "a3"],
    [3, 9, "a1"],
    [4, 9, "a2"],
    [6, 9, "a2"],
    [7, 9, "a3"],
  ];
  for (const [volume, maxVolume, code] of cases) {
    assert.equal(classifyBivariateCell(volume, maxVolume, 0).code, code);
  }
});

test("attention breakpoints and legend order put low volume and attention at bottom left", () => {
  assert.deepEqual(classifyBivariateCell(1, 6, 0.15), { code: "a1", label: "A1", xLevel: "low", yLevel: "low" });
  assert.deepEqual(classifyBivariateCell(4, 6, 0.151), { code: "b2", label: "B2", xLevel: "mid", yLevel: "mid" });
  assert.equal(classifyBivariateCell(4, 6, 0.49).code, "b2");
  assert.deepEqual(classifyBivariateCell(5, 6, 0.5), { code: "c3", label: "C3", xLevel: "high", yLevel: "high" });
  assert.deepEqual(BIVARIATE_GRID, ["c1", "c2", "c3", "b1", "b2", "b3", "a1", "a2", "a3"]);
  assert.deepEqual([...BIVARIATE_GRID].sort(), BIVARIATE_CELLS);
});

function luminance(hex: string) {
  const linear = (offset: number) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

test("every bivariate swatch meets WCAG AA in each theme and Color Assist combination", async () => {
  const css = await readFile(new URL("../css/tokens.css", import.meta.url), "utf8");
  const rules = Array.from(css.matchAll(/^(:root[^\n]*?)\s*\{([^}]+)\}/gm), ([, selector, body]) => [selector, body]);
  const themes = [
    ":root",
    ':root[data-theme="light"]',
    ':root[data-color-assist="on"]',
    ':root[data-theme="light"][data-color-assist="on"]',
  ];
  for (const theme of themes) {
    const palette = rules
      .filter(([selector]) => selector === theme)
      .map(([, body]) => body)
      .join("\n");
    for (const code of BIVARIATE_CELLS) {
      const context = `${theme} ${code}`;
      const fill = palette.match(new RegExp(`--biv-${code}: (#(?:[0-9a-f]{6}));`, "i"))?.[1];
      const ink = palette.match(new RegExp(`--biv-fg-${code}: (#(?:[0-9a-f]{6}));`, "i"))?.[1];
      assert.ok(fill && ink, context);
      const background = luminance(fill);
      const foreground = luminance(ink);
      const contrast = (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
      assert.ok(contrast >= 4.5, `${context} has ${contrast.toFixed(2)}:1 contrast`);
    }
  }
});
