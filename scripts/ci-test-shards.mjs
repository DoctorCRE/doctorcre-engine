import { spawnSync } from "node:child_process";
import { appendFileSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import audit from "../.perf-audit.json" with { type: "json" };
import {
	regressionTargets,
	regressionWorkers,
} from "../app/scripts/regression-settings.ts";
import {
	changedFiles,
	regressionFiles,
	runApp,
	runEngine,
	selectTests,
} from "./ci-test-selection.mjs";

export const engineFiles = () =>
	globSync("engine/**/*.test.ts")
		.filter(
			(file) =>
				!file.startsWith("engine/copy-") && !file.startsWith("engine/compare/"),
		)
		.sort();

export const browserFiles = (root = process.cwd()) =>
	globSync(["test/*.test.mjs", "test/*.browser.ts"], { cwd: join(root, "app") })
		.filter((file) => !file.endsWith("-check.test.mjs"))
		.sort();

function fileWeights(files, milliseconds) {
	const measured = Object.values(milliseconds);
	const estimate = Math.max(
		1,
		Math.round(
			measured.reduce((sum, value) => sum + value, 0) / measured.length,
		) || 0,
	);
	return files.map((file) => ({ file, ms: milliseconds[file] ?? estimate }));
}

export function balance(files, milliseconds, count, initialMilliseconds = []) {
	const weights = fileWeights(files.toSorted(), milliseconds).sort(
		(a, b) => b.ms - a.ms,
	);
	const shards = Array.from({ length: count }, (_, index) => ({
		shard: index + 1,
		files: [],
		milliseconds: initialMilliseconds[index] ?? 0,
	}));
	for (const { file, ms } of weights) {
		const lightest = shards.reduce((a, b) =>
			a.milliseconds <= b.milliseconds ? a : b,
		);
		lightest.files.push(file);
		lightest.milliseconds += ms;
	}
	return shards;
}

function timing(root, path) {
	return JSON.parse(readFileSync(join(root, path), "utf8"));
}

function queuedWallMilliseconds(files, timings, workers) {
	const loads = Array(workers).fill(0);
	for (const { ms } of fileWeights(files, timings)) {
		loads[loads.indexOf(Math.min(...loads))] += ms;
	}
	return Math.max(...loads);
}

function balanceByWallTime(
	files,
	timings,
	count,
	workers,
	scoreWall = (wall) => wall,
) {
	const weights = fileWeights(files.toSorted(), timings).sort(
		(a, b) => b.ms - a.ms,
	);
	const buckets = Array.from({ length: count }, () => ({
		files: [],
		total: 0,
		wallMilliseconds: 0,
	}));
	for (const { file, ms } of weights) {
		let best = buckets[0];
		let bestScore = Number.POSITIVE_INFINITY;
		let bestWall = 0;
		for (const bucket of buckets) {
			const wall = queuedWallMilliseconds(
				[...bucket.files, file].toSorted(),
				timings,
				workers,
			);
			const score = scoreWall(wall, bucket.wallMilliseconds);
			if (
				score < bestScore ||
				(score === bestScore && bucket.total < best.total)
			) {
				bestScore = score;
				best = bucket;
				bestWall = wall;
			}
		}
		best.wallMilliseconds = bestWall;
		best.files.push(file);
		best.total += ms;
	}
	// Node and e2e both queue files in path order.
	return buckets
		.filter(({ files }) => files.length)
		.map(({ files, wallMilliseconds }) => ({
			files: files.sort(),
			wallMilliseconds,
		}));
}

function fitWallTime(
	files,
	timings,
	{ workers, setup, maxWallMs, maxShards = files.length, scoreWall },
) {
	if (!files.length) return [];
	const weights = fileWeights(files, timings);
	const work = weights.reduce((sum, { ms }) => sum + ms, 0);
	const wallLimit = Math.max(
		1,
		maxWallMs - setup,
		...weights.map(({ ms }) => ms),
	);
	const last = Math.max(1, Math.min(maxShards, files.length));
	const first = Math.max(
		1,
		Math.min(last, Math.ceil(work / (workers * wallLimit))),
	);
	let best;
	let bestWall = Infinity;
	for (let count = first; count <= last; count++) {
		const jobs = balanceByWallTime(files, timings, count, workers, scoreWall);
		const wall = Math.max(
			...jobs.map(({ wallMilliseconds }) => wallMilliseconds),
		);
		if (wall < bestWall) {
			best = jobs;
			bestWall = wall;
		}
		if (wall <= wallLimit) break;
	}
	return best.map((job) => ({
		...job,
		wallMilliseconds: job.wallMilliseconds + setup,
	}));
}

// Leave room for runner variation and fit heavy files onto idle workers over extending a queue.
const shardWallHeadroom = 0.9;
const fitIdleWorkerFirst = (wall, previous) => wall + (wall - previous);

function nativeShards(files, timings, maxWallMs, maxShards) {
	const workers = 4;
	return fitWallTime(files, timings, {
		workers,
		setup: 10_000,
		maxWallMs: maxWallMs * shardWallHeadroom,
		maxShards,
		scoreWall: fitIdleWorkerFirst,
	}).map((job, index) => ({
		...job,
		lane: "shard",
		shard: index + 1,
		workers,
		browsers: "chromium webkit",
	}));
}

function regressionShards(files, timings, targets, maxWallMs) {
	const targetWallMs = maxWallMs * shardWallHeadroom;
	const jobs = targets.flatMap((target) =>
		fitWallTime(files, timings[target], {
			workers: regressionWorkers,
			setup: 4_000,
			maxWallMs: targetWallMs,
			scoreWall: fitIdleWorkerFirst,
		}).map((job) => ({ ...job, target })),
	);
	return jobs.map((job, index) => ({
		...job,
		shard: index + 1,
		lane: "regressions",
		browsers: "chromium",
	}));
}

export function appBrowserShards({
	root = process.cwd(),
	browser = browserFiles(root),
	regressions = regressionFiles(root),
	targets = regressionTargets.map(({ name }) => name),
	budgets = audit.shards,
	screen,
} = {}) {
	const nativeTimings = timing(
		root,
		"app/scripts/native-browser-timings.json",
	).milliseconds;
	const regressionTimings = timing(
		root,
		"app/scripts/regression-timings.json",
	).milliseconds;
	for (const [lane, samples] of Object.entries({
		native: nativeTimings,
		...Object.fromEntries(
			regressionTargets.map(({ name }) => [name, regressionTimings[name]]),
		),
	})) {
		if (
			!samples ||
			Object.values(samples).some((ms) => !Number.isSafeInteger(ms) || ms < 0)
		) {
			throw new Error(`Invalid ${lane} test timings`);
		}
	}
	const unmeasured = browser.filter(
		(file) => !Object.hasOwn(nativeTimings, file),
	);
	if (unmeasured.length) {
		throw new Error(
			`Missing native browser timings in app/scripts/native-browser-timings.json: ${unmeasured.join(", ")}`,
		);
	}
	const { maxBrowserWallMs, maxBrowserJobs, maxMergeGroupJobs, shardCount } =
		budgets;
	const regressionJobs = regressionShards(
		regressions,
		regressionTimings,
		targets,
		maxBrowserWallMs,
	);
	const fullOnly = screen
		? []
		: [
				{ lane: "journeys", browsers: "chromium" },
				{ lane: "performance", browsers: "chromium webkit" },
			];
	const browserBudget = Math.min(
		maxBrowserJobs,
		maxMergeGroupJobs - mergeGroupJobCount(root, shardCount, 0),
	);
	return [
		...nativeShards(
			browser,
			nativeTimings,
			maxBrowserWallMs,
			browserBudget - regressionJobs.length - fullOnly.length,
		),
		...regressionJobs,
		...fullOnly,
	];
}

export function mergeGroupJobCount(root, engine, browser) {
	const workflow = readFileSync(
		join(root, ".github/workflows/check.yml"),
		"utf8",
	);
	const jobs = workflow.split(/^jobs:$/m)[1];
	const counts = {
		queued: 0,
		"test-strength": 0,
		engine,
		"app-browser": browser,
	};
	let total = 0;
	for (const [, name] of jobs.matchAll(/^ {2}([\w-]+):/gm))
		total += counts[name] ?? 1;
	return total;
}

export function matrices({
	engine = engineFiles(),
	browser,
	regressions,
	targets,
	screen,
} = {}) {
	const { milliseconds: engineTimings, typeCheckWeight } = timing(
		process.cwd(),
		"scripts/ci-engine-timings.json",
	);
	return {
		engine: balance(engine, engineTimings, audit.shards.shardCount, [
			typeCheckWeight,
		]),
		browser: appBrowserShards({ browser, regressions, targets, screen }),
	};
}

function checkChanged(ref = "origin/main") {
	const root = fileURLToPath(new URL("../", import.meta.url));
	const cwd = join(root, "app");
	const base = spawnSync("git", ["merge-base", "--", "HEAD", ref], {
		cwd: root,
		encoding: "utf8",
	});
	if (base.status !== 0)
		throw new Error(`Cannot find the merge base for ${ref}`);
	const selected = selectTests({
		event: "pull_request",
		changes: changedFiles(base.stdout.trim(), root, { worktree: true }),
		browser: browserFiles(root),
		regressions: regressionFiles(root),
	});
	console.log(
		`App check: ${selected.screen ?? "full suite"} (${selected.browser.length} native, ${selected.regressions.length} regression files)`,
	);
	const npm = (script, directory = cwd) => ["npm", ["run", script], directory];
	for (const [command, args, directory] of [
		npm("probe:all", root),
		npm("check:static"),
		npm("check:unit"),
		[
			process.execPath,
			[
				"--test",
				"--test-concurrency=2",
				"--test-timeout=180000",
				"--",
				...selected.browser,
			],
			cwd,
		],
		npm("build"),
		[
			process.execPath,
			[
				"node_modules/.bin/e2e",
				"run",
				"--config",
				"e2e.regressions.config.ts",
				"--",
				...selected.regressions,
			],
			cwd,
		],
	]) {
		const result = spawnSync(command, args, {
			cwd: directory,
			stdio: "inherit",
		});
		if (result.error) throw result.error;
		if (result.status !== 0) return result.status ?? 1;
	}
	return 0;
}

if (import.meta.main && process.argv[2] === "--changed") {
	process.exitCode = checkChanged(process.argv[3]);
} else if (import.meta.main) {
	const event = process.env.GITHUB_EVENT_NAME;
	const changes = changedFiles(process.env.BASE_SHA);
	const selected = selectTests({
		event,
		changes,
		engine: engineFiles(),
		browser: browserFiles(),
	});
	const { engine, browser } = matrices(selected);
	const output =
		`app=${runApp(event, changes)}\n` +
		`run_engine=${runEngine(event, changes)}\n` +
		`engine=${JSON.stringify({ include: engine })}\n` +
		`browser=${JSON.stringify({ include: browser })}\n`;
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(process.env.GITHUB_OUTPUT, output);
	else process.stdout.write(output);
}
