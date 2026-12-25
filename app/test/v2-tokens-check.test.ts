import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const css = await readFile(new URL("../css/tokens.css", import.meta.url), "utf8");
const theme = (selector: string): Record<string, string> =>
  Object.fromEntries(
    [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]+)\}/g)]
      .filter(([, target]) => target?.split(",").some((part) => part.trim() === selector))
      .flatMap(([, , body]) =>
        [...(body ?? "").matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]),
      ),
  );
const dark = theme(":root");
const light = { ...dark, ...theme(':root[data-theme="light"]') };
const midnight = { ...dark, ...theme(':root[data-palette="midnight-slate"]') };
const paper = { ...light, ...theme(':root[data-palette="matte-paper"]') };
const darkAssist = theme(':root[data-color-assist="on"]');
const lightAssist = theme(':root[data-theme="light"][data-color-assist="on"]');
const midnightAssist = theme(':root[data-palette="midnight-slate"][data-color-assist="on"]');
const paperAssist = theme(':root[data-palette="matte-paper"][data-color-assist="on"]');

function rgb(text: string | undefined) {
  assert.ok(text, "Each tested token must be defined");
  if (text.startsWith("#")) {
    const hex = text.length === 4 ? [...text.slice(1)].map((digit) => digit.repeat(2)).join("") : text.slice(1);
    return [...hex.matchAll(/../g)].map((pair) => Number.parseInt(pair[0], 16));
  }
  const rgba = /^rgba\(([^)]+)\)$/.exec(text);
  assert.ok(rgba?.[1], `Unsupported colour: ${text}`);
  return rgba[1].split(",").map(Number);
}

function composite(over: number[], under: number[]) {
  const [r, g, b, alpha] = over;
  assert.ok(r !== undefined && g !== undefined && b !== undefined && alpha !== undefined);
  return [r, g, b].map((channel, index) => alpha * channel + (1 - alpha) * (under[index] ?? 0));
}
function luminance(color: number[]) {
  const linear = color.map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

function contrast(a: number[], b: number[]) {
  const bright = luminance(a) + 0.05;
  const dim = luminance(b) + 0.05;
  return Math.max(bright, dim) / Math.min(bright, dim);
}

const surfaces = ["bg-app", "bg-well", "bg-sheet", "bg-folio", "bg-raised", "bg-overlay"];
const states = ["fill", "hover", "selected", "pressed"];
const statuses = ["ok", "warn", "danger", "info", "hold"];
for (const [name, tokens, curated] of [
  ["dark", dark, false],
  ["light", light, false],
  ["midnight-slate", midnight, true],
  ["matte-paper", paper, true],
  ["midnight-slate with Color Assist", { ...midnight, ...darkAssist, ...midnightAssist }, true],
  ["matte-paper with Color Assist", { ...paper, ...darkAssist, ...lightAssist, ...paperAssist }, true],
] as const) {
  test(`v2 ${name} text and indicators meet AA on their surfaces and state layers`, () => {
    const failures: string[] = [];
    const color = (token: string) => {
      const value = tokens[token];
      const alias = value?.match(/^var\(--([\w-]+)\)$/)?.[1];
      return rgb(alias ? tokens[alias] : value);
    };
    const check = (ink: string, surface: number[], against: string, threshold: number) => {
      const ratio = contrast(color(ink), surface);
      if (ratio < threshold) failures.push(`${ink} on ${against} = ${ratio.toFixed(3)} < ${threshold}`);
    };
    for (const surface of surfaces) {
      const base = rgb(tokens[surface]);
      check("fg-3", base, surface, 4.5);
      if (curated) {
        check("fg-4", base, surface, 4.5);
        for (const status of statuses) check(status, base, surface, 4.5);
        const chevron = tokens["field-chevron"]?.match(/stroke='%23([a-f\d]{6})'/i)?.[1];
        assert.ok(chevron && contrast(rgb(`#${chevron}`), base) >= 4.5, `${name} chevron on ${surface}`);
      }
      const backgrounds = [
        [surface, base] as const,
        ...states.map((state) => [`${surface}/${state}`, composite(rgb(tokens[state]), base)] as const),
      ];
      for (const [state, background] of backgrounds) {
        check("fg-1", background, state, curated ? 7 : 4.5);
        for (const ink of ["fg-2", "accent-ink", "danger-ink"]) check(ink, background, state, 4.5);
        for (const mark of [state === surface ? "ring" : "ring-on-state", "focus", "accent-mark"])
          check(mark, background, state, 3);
        for (const status of statuses) {
          const tint = composite([...rgb(tokens[status]), 0.14], background);
          check(`${status}-ink`, tint, `${state}/${status} tint`, 4.5);
          check(status, tint, `${state}/${status} tint`, 3);
        }
      }
      if (surface === "bg-app" || surface === "bg-sheet") {
        for (const age of ["age-0", "age-1", "age-2", "age-3"]) check(age, base, surface, 3);
      }
    }
    for (const accent of ["accent", "accent-hover", "accent-pressed", "accent-mark"])
      check("on-accent", color(accent), accent, curated ? 7 : 4.5);
    assert.deepEqual(failures, []);
  });
}

test("light theme fills every orange mark with one accent and white ink", () => {
  assert.equal(light.accent, "#c2550a");
  assert.equal(light["accent-mark"], light.accent);
  assert.equal(light["on-accent"], "#ffffff");
});
