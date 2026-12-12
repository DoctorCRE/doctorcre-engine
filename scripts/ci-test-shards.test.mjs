import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { regressionFiles } from "./ci-test-selection.mjs";
import {
	appBrowserShards,
	balance,
	engineFiles,
	matrices,
} from "./ci-test-shards.mjs";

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

test("existing work counts toward a shard's load before tests are assigned", () => {
	assert.deepEqual(balance(["a", "b", "c"], { a: 7, b: 4, c: 2 }, 2, [3]), [
		{ shard: 1, files: ["b", "c"], milliseconds: 9 },
		{ shard: 2, files: ["a"], milliseconds: 7 },
	]);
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
	assert.deepEqual(engine.flatMap(({ files }) => files).sort(), engineFiles());
	assert.deepEqual(
		[...unit, ...native.flatMap(({ files }) => files)].sort(),
		[...new Set([...unit, ...originalBrowser])].sort(),
	);
	assert.equal(native.length, 6);
	assert.deepEqual(
		browser.filter(({ files }) => !files).map(({ lane }) => lane),
		["journeys", "performance", "live"],
	);
	for (const shard of native) {
		assert.equal(shard.workers, 3);
		assert.deepEqual(shard.files, shard.files.toSorted());
		assert.ok(shard.wallMilliseconds <= 420_000, shard.wallMilliseconds);
	}
});

test("Engine spreads the four slowest files and balances the type check", () => {
	const { milliseconds, typeCheckWeight } = JSON.parse(
		readFileSync(new URL("./ci-engine-timings.json", import.meta.url), "utf8"),
	);
	const { engine } = matrices();
	const slowest = engineFiles()
		.filter((file) => file in milliseconds)
		.sort((a, b) => milliseconds[b] - milliseconds[a])
		.slice(0, 4);
	const weights = engine.map((shard) => shard.milliseconds);
	const emptyWeights = matrices({ engine: [], browser: [] }).engine.map(
		(shard) => shard.milliseconds,
	);

	assert.ok(typeCheckWeight > 0);
	assert.deepEqual(emptyWeights, [typeCheckWeight, 0, 0, 0]);
	assert.deepEqual(
		engine.map(
			({ files }) => files.filter((file) => slowest.includes(file)).length,
		),
		[1, 1, 1, 1],
	);
	assert.ok(Math.max(...weights) - Math.min(...weights) < 1_000, weights);
});

test("runs every whole regression file once per target within the browser job budget", () => {
	const { browser } = matrices();
	const shards = browser.filter(({ lane }) => lane === "regressions");
	const targets = [
		"app-desktop-dark",
		"app-desktop-light",
		"app-phone-dark",
		"app-phone-light",
	];
	assert.deepEqual([...new Set(shards.map(({ target }) => target))], targets);
	assert.equal(new Set(shards.map(({ shard }) => shard)).size, shards.length);
	for (const { browsers, files, shard, target, wallMilliseconds } of shards) {
		assert.equal(browsers, "chromium");
		assert.ok(files.length);
		const budget = 420_000;
		assert.ok(
			wallMilliseconds <= budget,
			`Regression shard ${shard} (${target}) estimates ${wallMilliseconds} ms, above the ${budget} ms budget`,
		);
	}
	assert.deepEqual(browser, appBrowserShards());
	assert.ok(
		browser.length <= 16,
		`Expected at most 16 browser jobs, got ${browser.length}`,
	);
	assert.ok(shards.every(({ testShard }) => testShard === undefined));
	for (const target of targets) {
		const jobs = shards.filter((shard) => shard.target === target);
		assert.deepEqual(
			jobs.flatMap(({ files }) => files).sort(),
			regressionFiles(),
		);
	}
});

test("desktop light splits the spatial suites that timed out together", () => {
	const slow = ["charts", "marketing", "doc-chats"].map(
		(name) => `tests/regressions/${name}-spatial.e2e.ts`,
	);
	const jobs = matrices().browser.filter(
		({ target }) => target === "app-desktop-light",
	);
	assert.ok(
		jobs.every(({ files }) => !slow.every((file) => files.includes(file))),
	);
});
