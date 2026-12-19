import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import traverse, { type Binding, type NodePath } from "@babel/traverse";
import { build } from "esbuild";
import { SHARED_SOURCE, uiAssets } from "./ui-bundle.ts";

type BabelNode = NodePath["node"];
type AnyPath = NodePath<BabelNode | null>;
type BabelFile = Extract<BabelNode, { type: "File" }>;
type ObjectMember = Extract<BabelNode, { type: "ObjectProperty" | "ObjectMethod" | "SpreadElement" }>;
type ParserPlugin = string | [string, Record<string, unknown>];
type BabelCore = {
  parseSync(
    code: string,
    options: {
      sourceType: "unambiguous" | "module";
      configFile: false;
      babelrc: false;
      parserOpts?: { plugins: ParserPlugin[] };
    },
  ): BabelFile | null;
};
type Loads = Map<number, string>;
type SourceCheck = { errors: string[]; imports: string[] };
type BuildInputs = { entryPoints: string[] } | { stdin: { contents: string; resolveDir: string } };

const require = createRequire(import.meta.url);
// @babel/core's declarations import the untyped convert-source-map package, so name the one call used here.
const { parseSync }: BabelCore = require("@babel/core");

const network = /^(?:node:)?(?:https?|http2|net|tls)$/;
const constructors: ReadonlySet<unknown> = new Set([
  "createServer",
  "createSecureServer",
  "Server",
  "Http2Server",
  "Http2SecureServer",
]);
const transportExports: ReadonlySet<unknown> = new Set(["startFixture", "startWorkerFixture", "fixtureKey"]);
const outputFields: ReadonlySet<unknown> = new Set(["text", "contents"]);
const compilerMembers: ReadonlySet<unknown> = new Set(["rebuild", "cancel", "dispose"]);
const buildFields: ReadonlySet<unknown> = new Set(["entryPoints", "stdin", "bundle", "write", "platform", "format"]);
const stdinFields: ReadonlySet<unknown> = new Set(["contents", "resolveDir"]);
const transport = "scripts/fixture-http.ts";

const nameOf = (node: unknown): string | undefined =>
  typeof node === "object" && node !== null && "name" in node && typeof node.name === "string" ? node.name : undefined;
const literalValue = (node: unknown): unknown =>
  typeof node === "object" && node !== null && "value" in node ? node.value : undefined;
const isString = (value: unknown): value is string => typeof value === "string";
const text = (node: BabelNode | null | undefined): string | undefined => {
  if (node?.type === "StringLiteral") return node.value;
  if (node?.type !== "BinaryExpression" || node.operator !== "+") return undefined;
  const left = text(node.left);
  const right = text(node.right);
  return left !== undefined && right !== undefined ? left + right : undefined;
};
const property = (node: BabelNode): string | undefined =>
  node.type === "MemberExpression" || node.type === "OptionalMemberExpression"
    ? node.computed
      ? text(node.property)
      : nameOf(node.property)
    : undefined;
const keyOf = (member: ObjectMember): unknown =>
  member.type === "SpreadElement" ? undefined : nameOf(member.key) || literalValue(member.key);
const importSource = (path: NodePath): unknown =>
  path.parent.type === "ImportDeclaration" ? path.parent.source.value : undefined;
function single<T>(path: T | T[]): T | undefined {
  return Array.isArray(path) ? undefined : path;
}

function finiteModules(
  candidate: AnyPath | AnyPath[] | null | undefined,
  seen = new Set<BabelNode>(),
): string[] | undefined {
  const path = candidate && single(candidate);
  if (!path?.node || seen.has(path.node)) return;
  const next = new Set(seen).add(path.node);
  const evaluated = path.evaluate();
  const value: unknown = evaluated.value;
  if (evaluated.confident && typeof value === "string") return [value];
  if (path.isMemberExpression() && !path.node.computed && nameOf(path.node.property) === "href") {
    const object = path.get("object");
    if (
      object.isNewExpression() &&
      nameOf(object.node.callee) === "URL" &&
      !object.scope.getBinding("URL") &&
      object.get("arguments")[1]?.matchesPattern("import.meta.url")
    )
      return finiteModules(object.get("arguments")[0], next);
  }
  if (path.isIdentifier()) return identifierModules(path.scope.getBinding(path.node.name), next);
  if (path.isConditionalExpression()) {
    const left = finiteModules(path.get("consequent"), next);
    const right = finiteModules(path.get("alternate"), next);
    if (left && right) return [...new Set([...left, ...right])];
  }
  if (path.isTemplateLiteral()) {
    const expressions = path.get("expressions");
    let prefix = "";
    for (const [index, quasi] of path.node.quasis.entries()) {
      const literal = quasi.value.cooked;
      if (literal == null) return;
      prefix += literal;
      if (prefix.includes("?") && /^(?:\.|\/|https?:\/\/)/.test(prefix)) return [prefix.split("?")[0] ?? ""];
      if (index < expressions.length) {
        const part = finiteModules(expressions[index], next);
        if (part?.length !== 1) return;
        prefix += part[0];
      }
    }
    return [prefix];
  }
  if (path.isCallExpression() && !path.node.arguments.length) {
    const callee = path.get("callee");
    const binding = callee.isIdentifier() ? path.scope.getBinding(callee.node.name) : undefined;
    if (!binding?.constant || !binding.path.isVariableDeclarator()) return;
    const init = binding.path.get("init");
    if (init.isArrowFunctionExpression() && !init.node.params.length && !init.get("body").isBlockStatement())
      return finiteModules(init.get("body"), next);
  }
}

function identifierModules(binding: Binding | undefined, seen: Set<BabelNode>): string[] | undefined {
  if (binding?.constant && binding.path.isVariableDeclarator()) return finiteModules(binding.path.get("init"), seen);
  if (binding?.kind !== "param" || !binding.constant) return;
  const fn = binding.path.parentPath;
  if (!fn?.isArrowFunctionExpression() || !fn.parentPath?.isVariableDeclarator()) return;
  const params: readonly BabelNode[] = fn.node.params;
  const index = params.indexOf(binding.path.node);
  const owner = fn.parentPath;
  const ownerName = nameOf(owner.node.id);
  const callable = ownerName === undefined ? undefined : owner.scope.getBinding(ownerName);
  if (!callable?.constant || !callable.referencePaths.length) return;
  const values: string[] = [];
  for (const reference of callable.referencePaths) {
    const call = reference.parentPath;
    if (!call?.isCallExpression() || call.node.callee !== reference.node) return;
    const argument = finiteModules(call.get("arguments")[index], seen);
    if (!argument) return;
    values.push(...argument);
  }
  return [...new Set(values)];
}

export function checkFixtureSource(
  source: string,
  filename = "fixture.mjs",
  {
    strictLoaders = true,
    transportDependency = false,
    resolvedLoads = new Map(),
  }: { strictLoaders?: boolean; transportDependency?: boolean; resolvedLoads?: Loads | undefined } = {},
): SourceCheck {
  const errors: string[] = [];
  const imports: string[] = [];
  const fail = (node: BabelNode, reason: string) => errors.push(`${filename}:${node.loc?.start.line || 1}: ${reason}`);
  let ast: BabelFile | null;
  try {
    ast = parseSync(source, {
      sourceType: "unambiguous",
      configFile: false,
      babelrc: false,
      parserOpts: {
        plugins: /\.[cm]?tsx?$/.test(filename)
          ? [["typescript", { dts: /\.d\.[cm]?ts$/.test(filename) }], ...(/\.tsx$/.test(filename) ? ["jsx"] : [])]
          : ["jsx"],
      },
    });
  } catch (error) {
    return { errors: [`${filename}:1: ${error instanceof Error ? error.message : String(error)}`], imports };
  }
  if (!ast) return { errors, imports };
  const isTransport = filename === transport;
  const loaders = new Set(["require"]);
  traverse(ast, {
    VariableDeclarator(path) {
      const init = path.get("init");
      if (!init.isCallExpression()) return;
      const callee = init.get("callee");
      if (!callee.isIdentifier()) return;
      const binding = path.scope.getBinding(callee.node.name);
      if (
        binding?.path.isImportSpecifier() &&
        nameOf(binding.path.node.imported) === "createRequire" &&
        path.node.id.type === "Identifier"
      )
        loaders.add(path.node.id.name);
    },
  });
  const moduleCheck = (node: BabelNode, name: string | undefined, names: unknown[]) => {
    if (typeof name !== "string") {
      if (strictLoaders) fail(node, "Dynamic module capability cannot be verified");
      return;
    }
    if (name.startsWith(".") || name.startsWith("/")) imports.push(name.split(/[?#]/)[0] ?? name);
    if (name.startsWith(".") && names.some((name) => constructors.has(name)))
      fail(node, "Cannot import a raw server factory outside the descriptor transport");
    if (/^(?:express|serve-static|send|sirv|http-server|fastify|koa|connect)$/.test(name))
      fail(node, "Static server packages bypass fixture transport");
    if ((isTransport || transportDependency) && /^(?:node:)?fs(?:\/|$)/.test(name))
      fail(node, "Fixture transport cannot import filesystem APIs");
    if (!network.test(name) || isTransport) return;
    if (names.some((n) => constructors.has(n) || n === "*"))
      fail(node, "Server construction belongs to scripts/fixture-http.ts");
  };
  const networkCapabilities = (path: NodePath, name: string | undefined) =>
    name !== undefined && network.test(name) && !isTransport ? loaderCapabilities(path) : ["*"];
  function namespaceReferences(binding: Binding | undefined) {
    for (const reference of binding?.referencePaths || []) {
      const parent = reference.parentPath;
      if (
        parent?.isMemberExpression() &&
        parent.node.object === reference.node &&
        property(parent.node) &&
        !constructors.has(property(parent.node))
      )
        continue;
      if (
        parent?.isVariableDeclarator() &&
        parent.node.id.type === "ObjectPattern" &&
        parent.node.id.properties.every((p) => {
          if (p.type !== "ObjectProperty") return false;
          const key = p.computed ? text(p.key) : keyOf(p);
          return key && !constructors.has(key);
        })
      )
        continue;
      fail(reference.node, "Cannot alias or acquire a raw server capability");
    }
  }
  function loaderCapabilities(path: NodePath): unknown[] {
    const parent = path.parentPath?.isAwaitExpression() ? path.parentPath.parentPath : path.parentPath;
    if (parent?.isMemberExpression()) return [property(parent.node) || "*"];
    if (parent?.isVariableDeclarator()) {
      const id = parent.node.id;
      if (id.type === "ObjectPattern")
        return id.properties.map((p) =>
          p.type === "ObjectProperty" ? (p.computed ? text(p.key) || "*" : keyOf(p)) : "*",
        );
      if (id.type === "Identifier") {
        namespaceReferences(parent.scope.getBinding(id.name));
        return [];
      }
    }
    return ["*"];
  }
  traverse(ast, {
    ImportDeclaration(path) {
      const node = path.node;
      if (node.importKind === "type") return;
      const name = node.source.value;
      // Namespace and default HTTP imports may expose read-only clients. Their references are checked below.
      moduleCheck(
        node,
        name,
        node.specifiers.flatMap((s) =>
          s.type === "ImportSpecifier" && s.importKind !== "type"
            ? [nameOf(s.imported) || literalValue(s.imported)]
            : [],
        ),
      );
      if (!network.test(name) || isTransport) return;
      for (const spec of path.get("specifiers")) {
        if (spec.node.type === "ImportSpecifier") continue;
        namespaceReferences(path.scope.getBinding(spec.node.local.name));
      }
    },
    ExportNamedDeclaration(path) {
      if (path.node.exportKind === "type") return;
      if (path.node.source)
        moduleCheck(
          path.node,
          path.node.source.value,
          path.node.specifiers.map((s) => ("local" in s ? nameOf(s.local) : undefined) || "*"),
        );
      if (isTransport) {
        const declaration = path.node.declaration;
        const names: unknown[] =
          declaration?.type === "VariableDeclaration"
            ? declaration.declarations.map((d) => nameOf(d.id))
            : [declaration && "id" in declaration ? nameOf(declaration.id) : undefined];
        names.push(...path.node.specifiers.map((s) => nameOf(s.exported)));
        if (names.filter(Boolean).some((n) => !transportExports.has(n)))
          fail(path.node, "Only descriptor transport exports are allowed");
      }
    },
    ExportDefaultDeclaration(path) {
      if (isTransport) fail(path.node, "Default transport exports are forbidden");
    },
    ExportAllDeclaration(path) {
      if (isTransport) fail(path.node, "Transport re-exports are forbidden");
      moduleCheck(path.node, path.node.source.value, ["*"]);
    },
    ImportExpression(path) {
      const start = path.node.start;
      const resolved = start == null ? undefined : resolvedLoads.get(start);
      const names = resolved === undefined ? finiteModules(path.get("source")) : [resolved];
      for (const name of names || [undefined]) moduleCheck(path.node, name, networkCapabilities(path, name));
    },
    ReferencedIdentifier(path) {
      const parent = path.parentPath;
      if (
        loaders.has(path.node.name) &&
        !(parent?.isMemberExpression() && parent.node.object === path.node && property(parent.node) === "resolve") &&
        !(parent?.isCallExpression() && parent.node.callee === path.node)
      )
        fail(path.node, "Cannot alias module loader");
    },
    OptionalMemberExpression(path) {
      if (!isTransport && constructors.has(property(path.node)))
        fail(path.node, "Server construction belongs to scripts/fixture-http.ts");
      if (property(path.node) === "getBuiltinModule")
        fail(path.node, "Optional builtin module capability is not verified");
    },
    MemberExpression(path) {
      if (!isTransport && constructors.has(property(path.node)))
        fail(path.node, "Server construction belongs to scripts/fixture-http.ts");
      if (
        property(path.node) === "getBuiltinModule" &&
        !(path.parentPath.isCallExpression() && path.parentPath.node.callee === path.node)
      )
        fail(path.node, "Cannot alias builtin module loader");
    },
    CallExpression(path) {
      const node = path.node;
      const member = node.callee.type === "MemberExpression" ? property(node.callee) : undefined;
      if (
        (node.callee.type === "Identifier" && loaders.has(node.callee.name)) ||
        member === "require" ||
        member === "getBuiltinModule"
      ) {
        const name = text(node.arguments[0]);
        moduleCheck(node, name, networkCapabilities(path, name));
      }
      if (node.callee.type === "MemberExpression" && member === "serve" && nameOf(node.callee.object) === "Bun")
        fail(node, "Bun server construction bypasses fixture transport");
    },
  });
  return { errors, imports };
}

// The import must read `outputFiles[0].text|contents` of one esbuild result
// binding and pass it straight to Buffer.from, or nothing proves its origin.
function readsOnlyFirstOutput(binding: Binding): boolean {
  return binding.referencePaths.every((reference) => {
    const member = reference.parentPath;
    const first = member?.parentPath;
    const output = first?.parentPath;
    const call = output?.parentPath;
    return (
      member?.isMemberExpression() &&
      member.node.object === reference.node &&
      property(member.node) === "outputFiles" &&
      first?.isMemberExpression() &&
      literalValue(first.node.property) === 0 &&
      output?.isMemberExpression() &&
      outputFields.has(property(output.node)) &&
      call?.isCallExpression() &&
      call.get("callee").matchesPattern("Buffer.from")
    );
  });
}

function compilerCall(binding: Binding): AnyPath | undefined {
  let call: AnyPath | null | undefined = single(binding.path.get("init"));
  if (call?.node && binding.constantViolations.length) return;
  if (!call?.node && binding.constantViolations.length === 1)
    call = single(binding.constantViolations[0]?.get("right"));
  if (call?.isAwaitExpression()) call = call.get("argument");
  if (!call?.isCallExpression()) return;
  const callee = call.get("callee");
  if (callee.isMemberExpression() && property(callee.node) === "rebuild") {
    const compilerName = nameOf(callee.node.object);
    const compiler = compilerName === undefined ? undefined : call.scope.getBinding(compilerName);
    if (
      !compiler?.constant ||
      compiler.referencePaths.some((reference) => {
        const member = reference.parentPath;
        const invocation = member?.parentPath;
        return (
          !member?.isMemberExpression() ||
          !compilerMembers.has(property(member.node)) ||
          !invocation?.isCallExpression() ||
          invocation.node.callee !== member.node ||
          invocation.node.arguments.length
        );
      })
    )
      return;
    call = single(compiler.path.get("init"));
    if (call?.isAwaitExpression()) call = call.get("argument");
  }
  return call ?? undefined;
}

function esbuildInputs(call: AnyPath, filename: string, root: string): BuildInputs | undefined {
  if (!call.isCallExpression()) return;
  const callee = call.get("callee");
  if (!callee.isIdentifier()) return;
  const compilerImport = call.scope.getBinding(callee.node.name)?.path;
  if (
    !compilerImport?.isImportSpecifier() ||
    importSource(compilerImport) !== "esbuild" ||
    !["build", "context"].includes(nameOf(compilerImport.node.imported) ?? "")
  )
    return;
  const options = call.get("arguments")[0];
  if (!options?.isObjectExpression() || options.node.properties.some((p) => p.type !== "ObjectProperty" || p.computed))
    return;
  if (
    new Set(options.node.properties.map((p) => nameOf("key" in p ? p.key : undefined))).size !==
    options.node.properties.length
  )
    return;
  const fields = new Map(
    options
      .get("properties")
      .flatMap((p) =>
        p.isObjectProperty() && !p.node.computed ? [[nameOf(p.node.key), p.get("value")] as const] : [],
      ),
  );
  if (
    fields.get("bundle")?.evaluate().value !== true ||
    fields.get("write")?.evaluate().value !== false ||
    fields.get("format")?.evaluate().value !== "esm" ||
    fields.get("platform")?.evaluate().value !== "node" ||
    [...fields.keys()].some((key) => !buildFields.has(key))
  )
    return;
  const entryPoints = fields.get("entryPoints");
  if (entryPoints) {
    const entry = entryPoints.evaluate();
    const value: unknown = entry.value;
    if (!entry.confident || !Array.isArray(value) || !value.every(isString)) return;
    return { entryPoints: value };
  }
  const stdin = fields.get("stdin");
  if (
    !stdin?.isObjectExpression() ||
    stdin.node.properties.some((p) => p.type !== "ObjectProperty" || p.computed || !stdinFields.has(nameOf(p.key)))
  )
    return;
  if (
    new Set(stdin.node.properties.map((p) => nameOf("key" in p ? p.key : undefined))).size !==
    stdin.node.properties.length
  )
    return;
  const stdinValues = new Map(
    stdin
      .get("properties")
      .flatMap((p) => (p.isObjectProperty() ? [[nameOf(p.node.key), p.get("value")] as const] : [])),
  );
  const directory = stdinValues.get("resolveDir");
  if (!directory?.isCallExpression()) return;
  const directoryCallee = directory.get("callee");
  if (!directoryCallee.isIdentifier()) return;
  const urlImport = directory.scope.getBinding(directoryCallee.node.name)?.path;
  const url = directory.get("arguments")[0];
  if (
    !urlImport?.isImportSpecifier() ||
    nameOf(urlImport.node.imported) !== "fileURLToPath" ||
    importSource(urlImport) !== "node:url" ||
    !url?.isNewExpression() ||
    nameOf(url.node.callee) !== "URL" ||
    text(url.node.arguments[0]) !== "../" ||
    !url.get("arguments")[1]?.matchesPattern("import.meta.url") ||
    dirname(filename) !== "scripts"
  )
    return;
  const contents = stdinValues.get("contents")?.evaluate();
  const value: unknown = contents?.value;
  if (!contents?.confident || typeof value !== "string") return;
  return { stdin: { contents: value, resolveDir: root } };
}

// Resolve data modules only when their bytes originate in a declared esbuild
// operation. Rebuild the actual graph; a data URL alone proves nothing.
async function generatedLoads(source: string, filename: string, root: string) {
  const loads: Loads = new Map();
  const modules = new Map<string, string>();
  let ast: BabelFile | null;
  try {
    ast = parseSync(source, { configFile: false, babelrc: false, sourceType: "module" });
  } catch {
    return { loads, modules };
  }
  if (!ast) return { loads, modules };
  const pending: Promise<unknown>[] = [];
  traverse(ast, {
    ImportExpression(path) {
      const value = path.get("source");
      if (
        !value.isTemplateLiteral() ||
        value.node.quasis.length !== 2 ||
        value.node.quasis[0]?.value.cooked !== "data:text/javascript;base64," ||
        value.node.quasis[1]?.value.cooked !== ""
      )
        return;
      const encoded = value.get("expressions")[0];
      if (!encoded?.isCallExpression()) return;
      const encoder = encoded.get("callee");
      if (
        !encoder.isMemberExpression() ||
        property(encoder.node) !== "toString" ||
        text(encoded.node.arguments[0]) !== "base64"
      )
        return;
      const buffer = encoder.get("object");
      if (
        !buffer.isCallExpression() ||
        !buffer.get("callee").matchesPattern("Buffer.from") ||
        buffer.scope.getBinding("Buffer")
      )
        return;
      const output = buffer.get("arguments")[0];
      if (!output?.isMemberExpression() || !outputFields.has(property(output.node))) return;
      const first = output.get("object");
      if (!first.isMemberExpression() || literalValue(first.node.property) !== 0) return;
      const files = first.get("object");
      if (!files.isMemberExpression() || property(files.node) !== "outputFiles") return;
      const resultName = nameOf(files.node.object);
      const binding = resultName === undefined ? undefined : files.scope.getBinding(resultName);
      if (!binding?.path.isVariableDeclarator() || !readsOnlyFirstOutput(binding)) return;
      const call = compilerCall(binding);
      const inputs = call && esbuildInputs(call, filename, root);
      const start = path.node.start;
      if (!inputs || start == null) return;
      const key = `./__generated_fixture_${start}.mjs`;
      loads.set(start, key);
      pending.push(
        build({ ...inputs, absWorkingDir: root, bundle: true, write: false, platform: "node", format: "esm" }).then(
          (result) => {
            const [built] = result.outputFiles;
            if (!built) throw new Error(`esbuild produced no module for ${filename}`);
            modules.set(relative(root, resolve(root, dirname(filename), key)), built.text);
          },
        ),
      );
    },
  });
  await Promise.all(pending);
  return { loads, modules };
}

function importTarget(root: string, file: string, imported: string, sources: Map<string, string>) {
  const path = relative(
    root,
    resolve(root, imported.startsWith("/") ? `.${imported}` : dirname(file), imported.startsWith("/") ? "" : imported),
  );
  const target = [path, ...[".mjs", ".js", ".ts", ".tsx"].map((ext) => path + ext), path.replace(/\.js$/, ".ts")].find(
    (candidate) => sources.has(candidate),
  );
  return { path, target, unresolved: !target && (/\.[cm]?[jt]sx?$/.test(path) || !/\.\w+$/.test(path)) };
}

export async function checkFixtureServers(root = fileURLToPath(new URL("../", import.meta.url))): Promise<string[]> {
  const git = (args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const scope = git(["rev-parse", "--show-prefix"]).trimEnd() === "app/" ? [".", SHARED_SOURCE] : ["."];
  const files = git(["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...scope])
    .split("\0")
    .filter((f) => /\.[cm]?[jt]sx?$|\.json$/.test(f));
  const results = new Map<string, SourceCheck>();
  const sources = new Map<string, string>();
  const loadResolutions = new Map<string, Loads>();
  for (const file of new Set(files)) {
    const source = await readFile(resolve(root, file), "utf8");
    sources.set(file, source);
    if (file.endsWith(".json")) {
      JSON.parse(source);
      continue;
    }
    const generated = await generatedLoads(source, file, root);
    loadResolutions.set(file, generated.loads);
    for (const [key, contents] of generated.modules) {
      sources.set(key, contents);
      results.set(key, checkFixtureSource(contents, key));
    }
    results.set(
      file,
      checkFixtureSource(source, file, { strictLoaders: file === transport, resolvedLoads: generated.loads }),
    );
  }
  if (sources.has("scripts/ui-bundle.ts")) {
    try {
      for (const [file, bytes] of await uiAssets(async (file) => {
        const source = sources.get(file);
        if (source === undefined) throw new Error(`Missing generated module input ${file}`);
        return source;
      })) {
        const source = bytes.toString();
        sources.set(file, source);
        results.set(file, checkFixtureSource(source, file, { strictLoaders: false }));
      }
    } catch (error) {
      return [
        `scripts/ui-bundle.ts:1: Generated fixture graph failed: ${error instanceof Error ? error.message : String(error)}`,
      ];
    }
  }
  const errors = [...results.values()].flatMap((r) => r.errors);
  const transportVisited = new Set<string>();
  function checkTransportGraph(file: string) {
    if (transportVisited.has(file)) return;
    transportVisited.add(file);
    const source = sources.get(file);
    if (source === undefined) {
      errors.push(`${file}:1: Unresolved transport dependency`);
      return;
    }
    const result = checkFixtureSource(source, file, { transportDependency: true });
    errors.push(...result.errors);
    for (const imported of result.imports) {
      const { target, unresolved } = importTarget(root, file, imported, sources);
      if (target) checkTransportGraph(target);
      else if (unresolved) errors.push(`${file}:1: Unresolved transport dependency ${imported}`);
    }
  }
  const visited = new Set<string>();
  function checkGraph(file: string) {
    if (file.endsWith(".json")) return;
    if (visited.has(file)) return;
    visited.add(file);
    const source = sources.get(file);
    if (source === undefined) {
      errors.push(`${file}:1: Fixture helper is outside scanned source`);
      return;
    }
    const result = checkFixtureSource(source, file, { resolvedLoads: loadResolutions.get(file) });
    errors.push(...result.errors);
    if (
      file === transport &&
      result.imports.some(
        (name) =>
          ![
            "../src/worker.ts",
            "../test/fixtures/worker-html.ts",
            "../src/ui/js/routes.ts",
            "./qa-fixture-dispatch.ts",
          ].includes(name),
      )
    )
      errors.push(`${file}:1: Transport must not import local helpers`);
    if (file === transport) checkTransportGraph(file);
    for (const imported of result.imports) {
      const { target, unresolved } = importTarget(root, file, imported, sources);
      if (target) checkGraph(target);
      else if (unresolved) errors.push(`${file}:1: Unresolved fixture helper ${imported}`);
    }
  }
  for (const [file, result] of results) {
    if (
      file === transport ||
      result.imports.some((path) => /(?:fixture-http)\.ts$/.test(path)) ||
      result.errors.some((error) => /Server construction|raw server|Bun server/.test(error))
    )
      checkGraph(file);
  }
  return [...new Set(errors)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const errors = await checkFixtureServers(process.argv[2]);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else console.log("Fixture server ownership check passed");
}
