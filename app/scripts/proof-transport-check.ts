// Threat model: accidental bypass by our own builders, not a determined adversary.
// Static checks catch obvious forms; proof fixtures enforce the reader marker at runtime.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";
import traverse, { type NodePath } from "@babel/traverse";
import { scriptErrorKind } from "./script-errors.ts";

type BabelNode = NodePath["node"];
type BabelFile = Extract<BabelNode, { type: "File" }>;
type AstNode = BabelNode | NonNullable<BabelFile["comments"]>[number];
type Parsed = { ast: BabelFile; error?: undefined } | { error: string };
type BabelCore = {
  parseSync(code: string, options: { sourceType: "module"; configFile: false; babelrc: false }): BabelFile | null;
};

const require = createRequire(import.meta.url);
// @babel/core's declarations import the untyped convert-source-map package, so name the one call used here.
const { parseSync }: BabelCore = require("@babel/core");

const networkModules = /^(?:node:)?(?:https?|http2|net|tls|dgram|dns|undici)(?:\/|$)|^(?:axios|got|node-fetch|ws)$/;
const controlledImports = new Map([
  ["child_process", ["execFileSync", "execFile"]],
  ["playwright", ["chromium"]],
  ["playwright-core", ["chromium"]],
  ["@playwright/test", ["chromium"]],
]);

const isAstNode = (value: unknown): value is AstNode =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
const nameOf = (node: unknown): string | undefined =>
  isAstNode(node) && "name" in node && typeof node.name === "string" ? node.name : undefined;
const literalValue = (node: unknown): unknown => (isAstNode(node) && "value" in node ? node.value : undefined);
const propertyName = (node: unknown): string | undefined =>
  isAstNode(node) && "property" in node ? nameOf(node.property) : undefined;
const keyName = (node: unknown): string | undefined =>
  isAstNode(node) && "key" in node ? nameOf(node.key) : undefined;

function parseProofSource(source: string, filename: string): Parsed {
  let code = source;
  if (filename.endsWith(".ts")) {
    try {
      code = stripTypeScriptTypes(code, { mode: "strip", sourceUrl: filename });
    } catch (error) {
      return { error: `${filename}: Node TypeScript stripping refused (${scriptErrorKind(error)})` };
    }
  }
  try {
    const ast = parseSync(code, { sourceType: "module", configFile: false, babelrc: false });
    return ast ? { ast } : { error: `${filename}: Proof source parse failed (empty)` };
  } catch (error) {
    return { error: `${filename}: Proof source parse failed (${scriptErrorKind(error)})` };
  }
}

export function checkProofSource(source: string, filename = "proof.mjs"): string[] {
  const parsed = parseProofSource(source, filename);
  return parsed.error === undefined ? checkParsedProofSource(parsed.ast, filename) : [parsed.error];
}

type NodeOf<Type extends AstNode["type"]> = Extract<AstNode, { type: Type }>;

function importIssues(node: NodeOf<"ImportDeclaration">): string[] {
  const module = node.source.value.replace(/^node:/, "");
  const issues = networkModules.test(module) ? [`network module must use shared reader ${module}`] : [];
  const allowed = controlledImports.get(module);
  if (!allowed) return issues;
  for (const specifier of node.specifiers) {
    const name =
      specifier.type === "ImportDefaultSpecifier"
        ? "default"
        : specifier.type === "ImportSpecifier"
          ? nameOf(specifier.imported)
          : undefined;
    if (!name || !allowed.includes(name)) issues.push(`undeclared network capability ${module} ${name || "*"}`);
  }
  return issues;
}

function subprocessIssues(node: NodeOf<"CallExpression">, subprocessNames: Set<string>): string[] {
  if (node.callee.type !== "Identifier" || !subprocessNames.has(node.callee.name)) return [];
  const [command, args] = node.arguments;
  const subcommand = args?.type === "ArrayExpression" ? literalValue(args.elements[0]) : undefined;
  const readOnlyGit =
    literalValue(command) === "git" &&
    typeof subcommand === "string" &&
    ["rev-parse", "merge-base", "log"].includes(subcommand);
  return readOnlyGit ? [] : ["only declared read-only git subprocesses are allowed"];
}

function identifierIssues(node: NodeOf<"Identifier">, parent?: AstNode): string[] {
  const issues = [];
  if (
    ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "require", "eval", "Function"].includes(node.name) &&
    !(node.name === "fetch" && parent?.type === "MemberExpression" && parent.property === node)
  )
    issues.push(`HTTP and code loading must use declared proof interfaces (${node.name})`);
  if (
    ["globalThis", "global", "self", "process"].includes(node.name) &&
    !(parent?.type === "MemberExpression" && parent.object === node)
  )
    issues.push("cannot alias global network capabilities");
  return issues;
}

function declaredRouteFetch(node: NodeOf<"MemberExpression">, parent?: AstNode): boolean {
  if (nameOf(node.object) !== "route" || parent?.type !== "CallExpression" || parent.callee !== node) return false;
  const [options] = parent.arguments;
  return (
    options?.type === "ObjectExpression" &&
    options.properties.every((property) => {
      const key = keyName(property);
      return key !== undefined && ["maxRedirects", "timeout"].includes(key);
    })
  );
}

function globalCapability(node: NodeOf<"MemberExpression">): boolean {
  const object = nameOf(node.object);
  const property = propertyName(node);
  if (!object || !["globalThis", "global", "self", "window", "process"].includes(object)) return false;
  return (
    node.computed ||
    (property !== undefined &&
      ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "getBuiltinModule", "mainModule"].includes(property))
  );
}

function memberIssues(node: NodeOf<"MemberExpression">, parent?: AstNode): string[] {
  const issues = [];
  if (propertyName(node) === "fetch" && !declaredRouteFetch(node, parent))
    issues.push("only the declared asset route may fetch through the browser");
  if (
    propertyName(node) === "request" &&
    nameOf(node.object) !== "verb" &&
    !(parent?.type === "CallExpression" && parent.callee === node)
  )
    issues.push("browser HTTP clients must use the shared reader");
  if (globalCapability(node)) issues.push("network capability must use declared proof interfaces");
  return issues;
}

function releaseUrlIssues(node: NodeOf<"StringLiteral">, parent?: AstNode): string[] {
  return /\/app-release(?:[?#]|$)/.test(node.value) &&
    parent?.type === "CallExpression" &&
    propertyName(parent.callee) === "goto"
    ? ["release HTTP belongs to the shared reader"]
    : [];
}

function nodeIssues(node: AstNode, parent: AstNode | undefined, subprocessNames: Set<string>): string[] {
  switch (node.type) {
    case "ImportDeclaration":
      return importIssues(node);
    case "CallExpression":
      return subprocessIssues(node, subprocessNames);
    case "Identifier":
      return identifierIssues(node, parent);
    case "MemberExpression":
      return memberIssues(node, parent);
    case "StringLiteral":
      return releaseUrlIssues(node, parent);
    default:
      return [];
  }
}

function checkParsedProofSource(ast: BabelFile, filename: string): string[] {
  const errors: string[] = [];
  const fail = (node: AstNode, reason: string) => errors.push(`${filename}:${node.loc?.start.line || 1}: ${reason}`);
  const subprocessNames = new Set<string>();
  for (const node of ast.program.body)
    if (node.type === "ImportDeclaration" && node.source.value.replace(/^node:/, "") === "child_process")
      for (const specifier of node.specifiers) subprocessNames.add(specifier.local.name);
  function visit(node: AstNode, parent?: AstNode) {
    for (const reason of nodeIssues(node, parent, subprocessNames)) fail(node, reason);
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra", "comments"].includes(key)) continue;
      for (const child of Array.isArray(value) ? value : [value]) if (isAstNode(child)) visit(child, node);
    }
  }
  const browserFunctions = new Set<BabelNode | null | undefined>();
  traverse(ast, {
    CallExpression(path) {
      const callee = path.node.callee;
      if (callee.type !== "MemberExpression" || propertyName(callee) !== "evaluate") return;
      const [argument] = path.get("arguments");
      if (argument?.isFunction()) browserFunctions.add(argument.node);
      else if (argument?.isIdentifier()) {
        const binding = argument.scope.getBinding(argument.node.name);
        if (binding?.path.isFunctionDeclaration()) browserFunctions.add(binding.path.node);
        else if (binding?.path.isVariableDeclarator()) browserFunctions.add(binding.path.node.init);
      }
    },
  });
  traverse(ast, {
    ImportExpression(path) {
      const source = path.node.source;
      if (
        source.type === "StringLiteral" &&
        !networkModules.test(source.value) &&
        !controlledImports.has(source.value.replace(/^node:/, ""))
      )
        return;
      if (source.type === "StringLiteral" && source.value === "playwright") {
        const declaration = path.parentPath.isAwaitExpression() ? path.parentPath.parent : path.parent;
        if (
          declaration?.type !== "VariableDeclarator" ||
          declaration.id.type !== "ObjectPattern" ||
          declaration.id.properties.some((property) => keyName(property) !== "chromium")
        )
          fail(path.node, "only the declared Chromium driver may be loaded");
        return;
      }
      const browserFunction = path.findParent((parent) => parent.isFunction() && browserFunctions.has(parent.node));
      if (browserFunction) return;
      fail(path.node, "module loading outside the declared browser evaluation");
    },
    ReferencedIdentifier(path) {
      if (
        subprocessNames.has(path.node.name) &&
        !(path.parent.type === "CallExpression" && path.parent.callee === path.node)
      )
        fail(path.node, "cannot alias a subprocess capability");
    },
  });
  visit(ast);
  return [...new Set(errors)];
}

export async function proofRunners(root = new URL("../", import.meta.url)): Promise<string[]> {
  return (await readdir(new URL("scripts/", root))).filter((name) => /^prove-.*\.(?:mjs|ts)$/.test(name));
}

export async function checkProofTransports(root = new URL("../", import.meta.url)): Promise<string[]> {
  const scripts = new URL("scripts/", root);
  const errors: string[] = [];
  // These app clients are exercised with data: seeds and injected fixture transports.
  const appFixtureClients = new Set(
    ["../src/ui/js/fixture-client.ts", "../src/ui/js/live-client.ts"].map((path) => new URL(path, scripts).href),
  );
  const visited = new Map<string, number>();
  async function inspect(url: URL, depth: number) {
    if (
      url.href === new URL("./proof-browser.ts", import.meta.url).href ||
      appFixtureClients.has(url.href) ||
      url.href === new URL("app-release-reader.ts", scripts).href ||
      (visited.get(url.href) ?? -1) >= depth
    )
      return;
    visited.set(url.href, depth);
    const source = await readFile(url, "utf8");
    const filename = url.href.slice(root.href.length);
    if (url.pathname.endsWith(".json")) {
      try {
        JSON.parse(source);
      } catch {
        errors.push(`${filename}: invalid JSON import`);
      }
      return;
    }
    const parsed = parseProofSource(source, filename.replace(/^scripts\//, ""));
    if (parsed.error !== undefined) {
      errors.push(parsed.error);
      return;
    }
    errors.push(...checkParsedProofSource(parsed.ast, filename.replace(/^scripts\//, "")));
    if (depth === 0) return;
    for (const node of parsed.ast.program.body) {
      if (
        node.type !== "ImportDeclaration" &&
        node.type !== "ExportNamedDeclaration" &&
        node.type !== "ExportAllDeclaration"
      )
        continue;
      if (node.source?.value.startsWith(".")) await inspect(new URL(node.source.value, url), depth - 1);
    }
  }
  for (const file of await proofRunners(root)) {
    if (file === "prove-loop-lint-coverage.ts") {
      const source = await readFile(new URL(file, scripts));
      if (
        createHash("sha256").update(source).digest("hex") !==
        "8abfe172dcf5c262093d34d9bffd6f0057436d8e8fcff3326b18a30941bc4154"
      )
        errors.push(`${file}: historical lint test changed; re-review its capabilities`);
      continue;
    }
    await inspect(new URL(file, scripts), 2);
  }
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = await checkProofTransports(process.argv[2] ? pathToFileURL(`${process.argv[2]}/`) : undefined);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else console.log("Proof HTTP transport allowlist passed");
}
