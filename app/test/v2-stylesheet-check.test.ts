import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

type StylesheetCheck = {
  assertNoCssGradients(path: string, source: string): void;
  isFirstPartyStylesheet(path: string): boolean;
};

function isStylesheetCheck(value: unknown): value is StylesheetCheck {
  return (
    typeof value === "object" &&
    value !== null &&
    "assertNoCssGradients" in value &&
    typeof value.assertNoCssGradients === "function" &&
    "isFirstPartyStylesheet" in value &&
    typeof value.isFirstPartyStylesheet === "function"
  );
}

const check: unknown = await import(import.meta.resolve("../scripts/check-repository.mjs"));
assert.ok(isStylesheetCheck(check));
const { assertNoCssGradients, isFirstPartyStylesheet } = check;

const boundaries: unknown = await import(import.meta.resolve("../scripts/repository-boundaries.mjs"));
assert.ok(
  typeof boundaries === "object" &&
    boundaries !== null &&
    "repositoryFiles" in boundaries &&
    typeof boundaries.repositoryFiles === "function",
);
const { repositoryFiles } = boundaries;

const root = fileURLToPath(new URL("../", import.meta.url));
const paths = ["tokens.css", "primitives.css", "app-shell.css", "record-panel.css"];
const edge = /\bborder-(?:top|bottom|left|right|(?:inline|block)-(?:start|end))\b/;
const accent = /--(?:accent|focus|status-|tag-mark|ok\b|warn\b|danger\b|info\b|hold\b)/;
const rawColor = /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(/i;
const ramp = new Set([12, 13, 14, 16, 18, 24]);

function runRepositoryCheck(path: string, css: string) {
  const fixture = fileURLToPath(new URL(`../${path}`, import.meta.url));
  const preload = `
    import fs from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    const read = fs.readFile;
    fs.readFile = (path, ...options) => path === ${JSON.stringify(fixture)}
      ? Promise.resolve(${JSON.stringify(css)})
      : read(path, ...options);
    syncBuiltinESMExports();
  `;
  return spawnSync(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(preload)}`,
      fileURLToPath(new URL("../scripts/check-repository.mjs", import.meta.url)),
    ],
    { encoding: "utf8" },
  );
}

for (const name of ["linear-gradient", "LINEAR-GRADIENT"]) {
  const css = `.demo { background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg/%3E"), ${name}(red, blue) }`;
  test(`the stylesheet check rejects ${name} after a data URI`, () => {
    assert.throws(() => assertNoCssGradients("css/app-shell.css", css), /app-shell\.css.*gradient/i);
  });
  test(`the repository check rejects ${name} after a data URI`, () => {
    const result = runRepositoryCheck("css/app-shell.css", css);
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.match(result.stderr, /css\/app-shell\.css.*gradient/i);
  });
}

test("both checks accept the two daylight gradients in the token stylesheet", async () => {
  const css = await readFile(new URL("../css/tokens.css", import.meta.url), "utf8");
  assertNoCssGradients("css/tokens.css", css);
  const result = runRepositoryCheck("css/tokens.css", css);
  assert.equal(result.status, 0, result.stderr);
});

test("a daylight token cannot exempt a second gradient in its value", () => {
  const css = `:root {
  --surface-daylight: radial-gradient(red, blue), linear-gradient(red, blue);
}`;
  assert.throws(() => assertNoCssGradients("css/tokens.css", css), /tokens\.css.*gradient/i);
});

test("every first-party stylesheet uses only approved gradients", async () => {
  const files: unknown = repositoryFiles(root);
  assert.ok(Array.isArray(files) && files.every((file) => typeof file === "string"));
  for (const file of files) {
    const path = relative(root, file);
    if (isFirstPartyStylesheet(path)) assertNoCssGradients(path, await readFile(file, "utf8"));
  }
});

for (const path of paths) {
  test(`${path} uses the v2 type ramp, palette tokens and full state rings`, async () => {
    const css = (await readFile(new URL(`../css/${path}`, import.meta.url), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, property, value] of css.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)/gm)) {
      if (!property || !value) continue;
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
