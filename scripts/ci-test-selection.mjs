import { spawnSync } from "node:child_process";
import { globSync, readFileSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";

const moduleExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const appTest = /^app\/test\/[^/]+\.(?:test\.(?:ts|mjs)|browser\.ts)$/;
const shared = /(?:^|[/-])(?:core|shared|fixtures?|helpers?)(?:[./-]|$)/;

export function changedFiles(base, root = process.cwd()) {
	if (!/^[a-f0-9]{40}$/.test(base ?? "")) return null;
	const diff = spawnSync(
		"git",
		["diff", "--no-renames", "--name-status", "-z", base, "HEAD", "--"],
		{ cwd: root, encoding: "utf8" },
	);
	if (diff.status !== 0) return null;
	const fields = diff.stdout.split("\0");
	fields.pop();
	if (fields.length % 2 !== 0) return null;
	const changes = [];
	for (let index = 0; index < fields.length; index += 2) {
		changes.push({ status: fields[index], path: fields[index + 1] });
	}
	return changes;
}

function isDocumentation(path) {
	return (
		["AGENTS.md", "CLAUDE.md", "README.md"].includes(path) ||
		path.startsWith("docs/")
	);
}

export function runApp(event, changes) {
	if (!changes) return true;
	const productChanges = changes.filter(({ path }) => !isDocumentation(path));
	return productChanges.some(
		({ path }) =>
			event !== "pull_request" || !/^(?:engine|scripts)\//.test(path),
	);
}

export function runEngine(event, changes) {
	if (event !== "pull_request" || !changes) return true;
	return changes.some(
		({ path }) => !path.startsWith("app/") && !isDocumentation(path),
	);
}

function focusedPath({ path, status }) {
	return (
		(status === "A" || status === "M") &&
		moduleExtension.test(path) &&
		!shared.test(path) &&
		(/^engine\/(?:[^/]+\/|[^/]+\.test\.ts$)/.test(path) || appTest.test(path))
	);
}

function localImport(file, specifier, exists) {
	if (!specifier.startsWith(".")) return undefined;
	const path = posix.normalize(
		posix.join(posix.dirname(file), specifier.split(/[?#]/, 1)[0]),
	);
	if (exists(path)) return path;
	for (const suffix of [
		".ts",
		".tsx",
		".js",
		".mjs",
		"/index.ts",
		"/index.js",
	]) {
		if (exists(path + suffix)) return path + suffix;
	}
	return null;
}

function importGraph({ files, root, parse, Visitor, browser }) {
	const importers = new Map();
	const opaque = new Set();
	const exists = (path) =>
		statSync(join(root, path), { throwIfNoEntry: false })?.isFile();
	const manifest = browser ? "app/package.json" : "package.json";
	const { dependencies, devDependencies } = exists(manifest)
		? JSON.parse(readFileSync(join(root, manifest), "utf8"))
		: {};
	const packages = new Set([
		...Object.keys(dependencies ?? {}),
		...Object.keys(devDependencies ?? {}),
	]);
	for (const file of files) {
		const source = readFileSync(join(root, file), "utf8");
		const { module, program, errors } = parse(file, source);
		if (errors.length) return null;
		let unresolved = false;
		const add = (specifier) => {
			if (!specifier.startsWith(".")) {
				if (isBuiltin(specifier) || specifier === "cloudflare:workers") return;
				if (browser && /^(?:\/|data:|https?:)/.test(specifier)) {
					opaque.add(file);
					return;
				}
				const packageName = specifier
					.split("/")
					.slice(0, specifier.startsWith("@") ? 2 : 1)
					.join("/");
				if (!packages.has(packageName)) unresolved = true;
				return;
			}
			const dependency = localImport(file, specifier, exists);
			if (dependency === null) unresolved = true;
			if (!dependency) return;
			if (!importers.has(dependency)) importers.set(dependency, new Set());
			importers.get(dependency).add(file);
		};
		for (const { moduleRequest, entries } of module.staticImports) {
			if (entries.length === 0 || entries.some(({ isType }) => !isType)) {
				add(moduleRequest.value);
			}
		}
		for (const { entries } of module.staticExports) {
			for (const { isType, moduleRequest } of entries) {
				if (!isType && moduleRequest) add(moduleRequest.value);
			}
		}
		if (
			module.dynamicImports.length ||
			/\b(?:require|loadBrowserCases)\b/.test(source)
		) {
			const load = (target) => {
				if (target?.type === "Literal" && typeof target.value === "string") {
					add(target.value);
				} else {
					opaque.add(file);
				}
			};
			new Visitor({
				ImportExpression(node) {
					load(node.source);
				},
				CallExpression(node) {
					const { callee } = node;
					if (
						callee.type === "Identifier" &&
						(callee.name === "require" ||
							(browser && callee.name === "loadBrowserCases"))
					) {
						load(node.arguments[0]);
					}
				},
			}).visit(program);
		}
		if (unresolved) return null;
	}
	return { importers, opaque };
}

function reachable(graph, changes, tests, browser) {
	if (
		!graph ||
		(!browser && graph.opaque.size) ||
		changes.some((file) => graph.opaque.has(file))
	)
		return null;
	// Computed browser imports can refer to URL-served modules and generated bundles.
	// Keep their owning tests in test-file-only changes.
	const affected = new Set([...changes, ...graph.opaque]);
	for (const file of affected) {
		for (const importer of graph.importers.get(file) ?? [])
			affected.add(importer);
	}
	return tests.filter((test) => affected.has(test));
}

export async function selectTests({
	event,
	changes,
	engine,
	browser,
	root = process.cwd(),
}) {
	const full = { engine, browser };
	if (
		event !== "pull_request" ||
		!changes?.length ||
		!changes.every(focusedPath)
	) {
		return full;
	}
	const { parseSync: parse, Visitor } = await import("oxc-parser");
	const engineChanges = changes
		.map(({ path }) => path)
		.filter((path) => path.startsWith("engine/"));
	const browserChanges = changes
		.map(({ path }) => path)
		.filter((path) => path.startsWith("app/"));
	const inventory = (pattern) =>
		globSync(pattern, { cwd: root }).filter((path) => !path.endsWith(".d.ts"));
	// An uncertain Engine dependency also prevents narrowing the browser suite.
	const affectedEngineTests = engineChanges.length
		? reachable(
				importGraph({
					files: inventory("engine/**/*.{ts,tsx,js,mjs,cjs,mts,cts}"),
					root,
					parse,
					Visitor,
					browser: false,
				}),
				engineChanges,
				engine,
				false,
			)
		: [];
	const browserSelected = browserChanges.length
		? reachable(
				importGraph({
					files: inventory("app/test/**/*.{ts,tsx,js,mjs,cjs,mts,cts}"),
					root,
					parse,
					Visitor,
					browser: true,
				}),
				browserChanges,
				browser.map((file) => `app/${file}`),
				true,
			)?.map((file) => file.slice("app/".length))
		: [];
	if (
		!affectedEngineTests ||
		(engineChanges.length && affectedEngineTests.length === 0) ||
		!browserSelected
	) {
		return full;
	}
	return { engine, browser: browserSelected };
}
