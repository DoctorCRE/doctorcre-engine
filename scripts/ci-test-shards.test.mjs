import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { test } from "node:test";
import { balance, matrices } from "./ci-test-shards.mjs";

test("heaviest files go first and ties have a stable order", () => {
	const timings = { a: 7, b: 5, c: 3, d: 1 };
	const shards = balance(["d", "c", "b", "a"], timings, 2);
	assert.deepEqual(shards, [
		{ shard: 1, files: ["a", "d"], milliseconds: 8 },
		{ shard: 2, files: ["b", "c"], milliseconds: 8 },
	]);
	assert.deepEqual(balance(["a", "b", "c", "d"], timings, 2), shards);
});

test("new files get a weight and sparse or empty suites keep empty shards", () => {
	assert.deepEqual(balance(["new"], { old: 40 }, 2), [
		{ shard: 1, files: ["new"], milliseconds: 40 },
		{ shard: 2, files: [], milliseconds: 0 },
	]);
	assert.ok(balance([], {}, 4).every(({ files }) => files.length === 0));
});

test("every Engine and native App file belongs to exactly one balanced shard", () => {
	const { engine, browser } = matrices();
	const native = browser.filter(({ lane }) => lane === "shard");
	const unit = globSync(["**/*.test.ts", "test/*-check.test.mjs"], {
		cwd: "app",
		exclude: ["**/node_modules", "build", "out"],
	});
	const originalBrowser = globSync(["test/*.test.mjs", "test/*.browser.ts"], {
		cwd: "app",
	});
	assert.equal(engine.length, 4);
	assert.equal(native.length, 12);
	assert.deepEqual(
		engine.flatMap(({ files }) => files).sort(),
		globSync("engine/**/*.test.ts")
			.filter(
				(file) =>
					!file.startsWith("engine/copy-") &&
					!file.startsWith("engine/compare/"),
			)
			.sort(),
	);
	assert.deepEqual(
		[...unit, ...native.flatMap(({ files }) => files)].sort(),
		[...new Set([...unit, ...originalBrowser])].sort(),
	);
	for (const shards of [engine, native]) {
		const weights = shards.map(({ milliseconds }) => milliseconds);
		assert.ok(Math.max(...weights) < Math.min(...weights) * 1.05, weights);
	}
});

test("schedules four Chromium regression shards without native browser files", () => {
	const { browser } = matrices([], []);
	assert.deepEqual(
		browser.filter(({ lane }) => lane === "regressions"),
		[
			{ lane: "regressions", shard: 1, total: 4, browsers: "chromium" },
			{ lane: "regressions", shard: 2, total: 4, browsers: "chromium" },
			{ lane: "regressions", shard: 3, total: 4, browsers: "chromium" },
			{ lane: "regressions", shard: 4, total: 4, browsers: "chromium" },
		],
	);
});
