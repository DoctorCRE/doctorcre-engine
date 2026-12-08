import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempDisposableSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
	changedFiles,
	runApp,
	runEngine,
	selectTests,
} from "./ci-test-selection.mjs";
import { matrices } from "./ci-test-shards.mjs";

const full = {
	engine: ["engine/deal/sale.test.ts", "engine/vendor/other.test.ts"],
	browser: ["test/list.browser.ts", "test/other.browser.ts"],
};

function write(root, path, content) {
	const file = join(root, path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content);
}

function fixture(root) {
	write(root, "engine/deal/price.ts", "export const price = 10;");
	write(root, "engine/deal/terms.ts", "export { price } from './price.ts';");
	write(root, full.engine[0], "import './terms.ts';");
	write(root, full.engine[1], "export {};");
	write(root, "app/test/list.test.mjs", "export const browserCases = [];");
	write(
		root,
		"app/test/list.browser.ts",
		"loadBrowserCases('./list.test.mjs');",
	);
	write(root, "app/test/other.browser.ts", "export {};");
}

const edit = (path) => ({ status: "M", path });
function select(root, changes, event = "pull_request") {
	return selectTests({ ...full, root, event, changes });
}

test("follows App browser-case loaders while keeping every Engine test", async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), "ci-selection-"));
	fixture(directory.path);
	const both = await select(directory.path, [
		edit("engine/deal/price.ts"),
		edit("app/test/list.test.mjs"),
	]);
	assert.deepEqual(both, {
		engine: full.engine,
		browser: [full.browser[0]],
	});
	const engine = await select(directory.path, [edit("engine/deal/price.ts")]);
	assert.deepEqual(engine, { engine: full.engine, browser: [] });
	const plan = matrices(engine.engine, engine.browser);
	assert.deepEqual(
		plan.engine.flatMap(({ files }) => files).sort(),
		full.engine,
	);
	assert.ok(
		plan.browser
			.filter(({ lane }) => lane === "shard")
			.every(({ files }) => files.length === 0),
	);
});

test("keeps the whole suite for shared paths, configuration, runtime surfaces and non-PR events", async () => {
	for (const path of [
		".github/workflows/check.yml",
		"engine/deal/core.ts",
		"engine/deal/shared.ts",
		"engine/test-database.ts",
		"app/test/browser-helper.ts",
		"app/test/fixture-data.ts",
		"app/src/ui/deal.tsx",
		"schema/next.sql",
		"app/tsconfig.worker.json",
		"package-lock.json",
		"docs/system.md",
	]) {
		assert.deepEqual(await select(".", [edit(path)]), full, path);
	}
	for (const event of ["merge_group", "push"]) {
		assert.deepEqual(
			await select(".", [edit("engine/deal/price.ts")], event),
			full,
		);
	}
	assert.deepEqual(await select(".", null), full);
});

test("an unresolved relative or computed Engine import forces the full suite", async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), "ci-selection-"));
	fixture(directory.path);
	for (const source of [
		"import './absent.ts';",
		"await import(runtimePath);",
	]) {
		write(directory.path, full.engine[0], source);
		assert.deepEqual(
			await select(directory.path, [edit("engine/deal/price.ts")]),
			full,
		);
	}
});

test("an unchanged opaque App test stays in a focused selection", async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), "ci-selection-"));
	fixture(directory.path);
	write(
		directory.path,
		"app/test/other.browser.ts",
		"await import(browserURL);",
	);
	const selected = await select(directory.path, [
		edit("app/test/list.test.mjs"),
	]);
	assert.deepEqual(selected, full);
	assert.deepEqual(
		await select(directory.path, [edit("app/test/other.browser.ts")]),
		full,
	);
});

test("deleting or renaming a tracked module selects the full suite", async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), "ci-selection-git-"));
	const git = (...args) =>
		execFileSync(
			"git",
			[
				"-c",
				"user.name=Fixture",
				"-c",
				"user.email=fixture@example.invalid",
				"-c",
				"commit.gpgsign=false",
				...args,
			],
			{ cwd: directory.path, encoding: "utf8" },
		);
	git("init", "-q", "--template=");
	fixture(directory.path);
	git("add", ".");
	git("commit", "-qm", "Synthetic baseline");
	const base = git("rev-parse", "HEAD").trim();
	renameSync(
		join(directory.path, "engine/deal/price.ts"),
		join(directory.path, "engine/deal/value.ts"),
	);
	git("add", ".");
	git("commit", "-qm", "Rename a module");
	const changes = changedFiles(base, directory.path);
	assert.deepEqual(changes, [
		{ status: "D", path: "engine/deal/price.ts" },
		{ status: "A", path: "engine/deal/value.ts" },
	]);
	assert.deepEqual(await select(directory.path, changes), full);
	assert.deepEqual(await select(directory.path, changes.slice(0, 1)), full);
	assert.equal(changedFiles("0".repeat(40), directory.path), null);
});

test("selects App jobs by event and changed path", () => {
	const changes = [
		"AGENTS.md",
		"CLAUDE.md",
		"README.md",
		"docs/screens/home.md",
	].map(edit);
	assert.equal(runApp("pull_request", changes), false);
	assert.equal(runApp("pull_request", [edit("engine/deal/price.ts")]), false);
	assert.equal(runApp("pull_request", [edit("app/test/list.test.mjs")]), true);
	assert.equal(runApp("pull_request", [edit("schema/next.sql")]), true);
	assert.equal(runApp("merge_group", [edit("engine/deal/price.ts")]), true);
	assert.equal(runApp("push", [edit("engine/deal/price.ts")]), true);
	assert.equal(runApp("pull_request", null), true);
});

test("skips Engine jobs on pull requests limited to App and documentation", () => {
	const changes = [
		"app/src/ui/deal.tsx",
		"docs/system.md",
		"README.md",
		"AGENTS.md",
		"CLAUDE.md",
	].map(edit);
	assert.equal(runEngine("pull_request", changes), false);
	assert.equal(runEngine("merge_group", changes), true);
	assert.equal(runEngine("push", changes), true);
	assert.equal(runEngine("pull_request", null), true);
});

test("keeps Engine jobs when any pull request path is outside App and documentation", () => {
	for (const path of [
		"shared/types.ts",
		"schema/next.sql",
		"engine/deal/price.ts",
		"studio/mail/README.md",
		"scripts/ci-test-shards.mjs",
		"package.json",
		"package-lock.json",
		".github/workflows/check.yml",
		".node-version",
	]) {
		assert.equal(
			runEngine("pull_request", [edit("app/README.md"), edit(path)]),
			true,
			path,
		);
	}
});
