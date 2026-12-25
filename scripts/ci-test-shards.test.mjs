import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";
import audit from "../.perf-audit.json" with { type: "json" };
import nativeTimings from "../app/scripts/native-browser-timings.json" with {
	type: "json",
};
import { regressionFiles, selectTests } from "./ci-test-selection.mjs";
import {
	appBrowserShards,
	balance,
	browserFiles,
	engineFiles,
	matrices,
	mergeGroupJobCount,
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
	assert.deepEqual(
		browser.filter(({ files }) => !files).map(({ lane }) => lane),
		["journeys", "performance"],
	);
	for (const shard of native) {
		assert.equal(shard.workers, 4);
		assert.deepEqual(shard.files, shard.files.toSorted());
	}
});

test("every scheduled native App file has a measured timing", () => {
	assert.deepEqual(
		browserFiles().filter(
			(file) => !Object.hasOwn(nativeTimings.milliseconds, file),
		),
		[],
	);
});

test("a small native selection uses one shard while the full suite uses more", () => {
	const browser = [
		"test/app-shell-navigation.browser.ts",
		"test/settings-navigation.browser.ts",
	];
	const jobs = appBrowserShards({
		browser,
		regressions: [],
		screen: "settings",
	});
	assert.equal(jobs.length, 1);
	assert.deepEqual(jobs[0].files, browser);
	assert.ok(
		appBrowserShards().filter(({ lane }) => lane === "shard").length > 1,
	);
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

test("PR edits cannot replace the required check and only drafts skip the shards", () => {
	const workflow = readFileSync(".github/workflows/check.yml", "utf8");
	assert.equal(
		workflow.match(/pull_request:\n +types: \[(.+)\]/)?.[1],
		"opened, synchronize, reopened, ready_for_review",
	);
	assert.doesNotMatch(workflow, /\bedited\b|github\.event\.changes\.base/);
	assert.match(
		workflow,
		/changes:\n +needs: queued\n +if: .*&& !github\.event\.pull_request\.draft }}/,
	);
	assert.match(
		workflow,
		/name: \$\{\{ github\.event\.pull_request\.draft && 'pr-body' \|\| 'check' }}/,
	);
	assert.match(
		workflow,
		/Require all applicable jobs to pass\n +if: \$\{\{ !github\.event\.pull_request\.draft }}/,
	);
});

for (const event of ["pull_request", "merge_group", "push"]) {
	test(`${event} runs each file once per selected target within both job and time budgets`, () => {
		const selected = selectTests({
			event,
			changes: null,
			browser: browserFiles(),
		});
		const { engine, browser } = matrices(selected);
		const targets =
			event === "pull_request"
				? ["app-desktop-dark", "app-phone-light"]
				: [
						"app-desktop-dark",
						"app-desktop-light",
						"app-phone-dark",
						"app-phone-light",
					];
		const native = browser.filter(({ lane }) => lane === "shard");
		assert.deepEqual(
			native.flatMap(({ files }) => files).sort(),
			browserFiles(),
		);
		const shards = browser.filter(({ lane }) => lane === "regressions");
		assert.deepEqual([...new Set(shards.map(({ target }) => target))], targets);
		assert.equal(new Set(shards.map(({ shard }) => shard)).size, shards.length);
		for (const target of targets) {
			const jobs = shards.filter((job) => job.target === target);
			assert.ok(
				jobs.every(
					(job) =>
						job.browsers === "chromium" &&
						job.files.length &&
						job.testShard === undefined,
				),
			);
			assert.deepEqual(
				jobs.flatMap(({ files }) => files).sort(),
				regressionFiles(),
			);
		}
		const { maxBrowserWallMs, maxBrowserJobs, maxMergeGroupJobs } =
			audit.shards;
		for (const job of [...native, ...shards]) {
			assert.ok(
				job.wallMilliseconds <= maxBrowserWallMs,
				`${job.lane} ${job.shard} estimates ${job.wallMilliseconds} ms`,
			);
		}
		assert.ok(
			browser.length <= maxBrowserJobs,
			`${browser.length} browser jobs`,
		);
		if (event === "merge_group") {
			assert.deepEqual(browser, appBrowserShards());
			const count = mergeGroupJobCount(
				process.cwd(),
				engine.length,
				browser.length,
			);
			assert.ok(count <= maxMergeGroupJobs, `${count} merge group jobs`);
		}
	});
}

test("one new regression file fits the merge group without retuning budgets", () => {
	const { engine, browser } = matrices({
		regressions: [...regressionFiles(), "tests/regressions/new.e2e.ts"],
	});
	const { maxBrowserWallMs, maxBrowserJobs, maxMergeGroupJobs } = audit.shards;
	assert.ok(browser.length <= maxBrowserJobs);
	assert.ok(
		mergeGroupJobCount(process.cwd(), engine.length, browser.length) <=
			maxMergeGroupJobs,
	);
	for (const job of browser.filter(({ lane }) => lane === "regressions"))
		assert.ok(
			job.wallMilliseconds <= maxBrowserWallMs,
			`${job.target} estimates ${job.wallMilliseconds} ms`,
		);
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

test("native shards keep headroom under the wall budget when shard slots allow", () => {
	const sample = browserFiles()
		.filter((file) => nativeTimings.milliseconds[file] >= 10_000)
		.slice(0, 8);
	const single = appBrowserShards({
		browser: sample,
		regressions: [],
		screen: "settings",
		budgets: { ...audit.shards, maxBrowserWallMs: 600_000 },
	});
	assert.equal(single.length, 1);
	const tightBudget = Math.ceil(single[0].wallMilliseconds / 0.95);
	const split = appBrowserShards({
		browser: sample,
		regressions: [],
		screen: "settings",
		budgets: { ...audit.shards, maxBrowserWallMs: tightBudget },
	});
	assert.ok(
		split.length > 1,
		`expected split under ${tightBudget} ms, got 1 shard at ${split[0].wallMilliseconds} ms`,
	);
	for (const job of split) {
		assert.ok(
			job.wallMilliseconds <= tightBudget * 0.9,
			`shard ${job.shard} estimates ${job.wallMilliseconds} ms above 90% of ${tightBudget} ms`,
		);
	}
});

test("native full suite fills all workers on every shard and keeps headroom below the wall budget", () => {
	const native = appBrowserShards().filter(({ lane }) => lane === "shard");
	const slowestFile = Math.max(
		...browserFiles().map((file) => nativeTimings.milliseconds[file]),
	);
	const ceiling = Math.max(
		audit.shards.maxBrowserWallMs * 0.9,
		slowestFile + 10_000,
	);
	for (const shard of native) {
		assert.ok(
			shard.files.length >= shard.workers,
			`native shard ${shard.shard} has ${shard.files.length} file(s) for ${shard.workers} workers`,
		);
		assert.ok(
			shard.wallMilliseconds <= ceiling,
			`native shard ${shard.shard} estimates ${shard.wallMilliseconds} ms above ${ceiling} ms`,
		);
	}
});
