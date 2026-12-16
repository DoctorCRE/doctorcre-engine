import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Scope = { vendorExceptions: string[]; legacyJavaScript: string[] };

function stringPaths(value: unknown): string[] {
  assert.ok(Array.isArray(value) && value.every((item: unknown) => typeof item === "string"));
  return value;
}

function migration(source: string) {
  const value: unknown = JSON.parse(source);
  assert.ok(typeof value === "object" && value !== null);
  assert.ok("vendorExceptions" in value && "legacyJavaScript" in value && "legacyTypeScript" in value);
  const { vendorExceptions, legacyJavaScript, legacyTypeScript } = value;
  assert.ok(typeof legacyTypeScript === "object" && legacyTypeScript !== null && !Array.isArray(legacyTypeScript));
  const frozen = new Map<string, string>();
  for (const [path, hash] of Object.entries(legacyTypeScript)) {
    assert.ok(typeof hash === "string");
    frozen.set(path, hash);
  }
  return {
    vendorExceptions: stringPaths(vendorExceptions),
    legacyJavaScript: stringPaths(legacyJavaScript),
    frozen,
  };
}

function manifestGrowth(current: ReturnType<typeof migration>): string[] {
  let base = process.env.BASE_SHA;
  if (!base) {
    const result = spawnSync("git", ["merge-base", "origin/main", "HEAD"], { encoding: "utf8" });
    if (result.status !== 0) return [];
    base = result.stdout.trim();
  }
  const ref = `${base}:./scripts/typescript-migration.json`;
  const previous = migration(execFileSync("git", ["show", ref], { encoding: "utf8" }));
  const allowed = new Set(previous.legacyJavaScript);
  const added = current.legacyJavaScript.filter((path) => !allowed.has(path));
  for (const [path, hash] of current.frozen) {
    if (previous.frozen.get(path) !== hash) added.push(`${path} cannot add or replace a frozen TypeScript hash`);
  }
  return added;
}

export function unexpectedJavaScript(paths: string[], allowed: Scope): string[] {
  const exceptions = new Set([...allowed.vendorExceptions, ...allowed.legacyJavaScript]);
  return paths.filter((path) => /\.(?:js|mjs|cjs|jsx)$/.test(path) && !exceptions.has(path));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.chdir(resolve(import.meta.dirname, ".."));
  const paths = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter((path) => path.length > 0 && existsSync(path));
  const current = migration(readFileSync(new URL("./typescript-migration.json", import.meta.url), "utf8"));
  const unexpected = [...unexpectedJavaScript(paths, current), ...manifestGrowth(current)];
  const gated = new Set<string>();
  for (const config of [
    "../tsconfig.node.generated.json",
    "../tsconfig.browser.generated.json",
    "../tsconfig.worker.json",
  ]) {
    const value: unknown = JSON.parse(readFileSync(new URL(config, import.meta.url), "utf8"));
    assert.ok(typeof value === "object" && value !== null && "files" in value);
    for (const file of stringPaths(value.files)) gated.add(file);
  }
  for (const path of paths.filter((path) => /\.[cm]?tsx?$/.test(path))) {
    if (gated.has(path)) continue;
    const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
    if (current.frozen.get(path) !== hash) unexpected.push(`${path} must join a strict tsconfig before it changes`);
  }
  if (unexpected.length) {
    process.stderr.write(`JavaScript and TypeScript migration violations:\n${unexpected.join("\n")}\n`);
    process.exitCode = 1;
  }
}
