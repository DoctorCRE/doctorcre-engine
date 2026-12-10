import { spawnSync } from "node:child_process";
import { appendFileSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

function nativeShards(files, timings) {
	return balance(files, timings, 30)
		.filter((shard) => shard.files.length)
		.map(({ files }, index) => ({
			lane: "shard",
			shard: index + 1,
			files,
			wallMilliseconds: 10_000 + queuedWallMilliseconds(files, timings, 2),
			browsers: "chromium webkit",
		}));
}

function balanceByWallTime(files, timings, count, workers) {
	const weights = fileWeights(files.toSorted(), timings).sort(
		(a, b) => b.ms - a.ms,
	);
	const buckets = Array.from({ length: count }, () => ({
		files: [],
		total: 0,
	}));
	for (const { file, ms } of weights) {
		let best = buckets[0];
		let bestWall = Number.POSITIVE_INFINITY;
		for (const bucket of buckets) {
			const wall = queuedWallMilliseconds(
				[...bucket.files, file].toSorted(),
				timings,
				workers,
			);
			if (wall < bestWall || (wall === bestWall && bucket.total < best.total)) {
				best = bucket;
				bestWall = wall;
			}
		}
		best.files.push(file);
		best.total += ms;
	}
	return buckets
		.filter(({ files }) => files.length)
		.map(({ files }) => ({
			files,
			// e2e queues file-target units in collection order.
			wallMilliseconds: queuedWallMilliseconds(
				files.toSorted(),
				timings,
				workers,
			),
		}));
}

function regressionShards(files, timings) {
	const jobs = regressionTargets.flatMap(({ name: target, width }) => {
		const samples = timings[target];
		const slices = files.flatMap((file) => {
			const sample = samples[file];
			if (!Array.isArray(sample)) return [];
			return sample.map((wallMilliseconds, index) => ({
				files: [file],
				testShard: `${index + 1}/${sample.length}`,
				wallMilliseconds,
			}));
		});
		const wholeFiles = files.filter((file) => !Array.isArray(samples[file]));
		const wholeFileTimings = Object.fromEntries(
			Object.entries(samples).filter(([, sample]) => !Array.isArray(sample)),
		);
		const bucketCount = Math.min(
			width === 390 ? 3 : 4,
			Math.ceil(wholeFiles.length / regressionWorkers),
		);
		const buckets = balanceByWallTime(
			wholeFiles,
			wholeFileTimings,
			bucketCount,
			regressionWorkers,
		);
		return [...slices, ...buckets].map((job) => ({ ...job, target }));
	});
	return jobs.map((job, index) => ({
		...job,
		shard: index + 1,
		wallMilliseconds: job.wallMilliseconds + 4_000,
		lane: "regressions",
		browsers: "chromium",
	}));
}

export function appBrowserShards({
	root = process.cwd(),
	browser = browserFiles(root),
	regressions = regressionFiles(root),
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
			Object.values(samples)
				.flat()
				.some((ms) => !Number.isSafeInteger(ms) || ms < 0)
		) {
			throw new Error(`Invalid ${lane} test timings`);
		}
	}
	return [
		...nativeShards(browser, nativeTimings),
		...regressionShards(regressions, regressionTimings),
	];
}

export function matrices({
	engine = engineFiles(),
	browser,
	regressions,
	screen,
} = {}) {
	const { milliseconds: engineTimings, typeCheckWeight } = timing(
		process.cwd(),
		"scripts/ci-engine-timings.json",
	);
	return {
		engine: balance(engine, engineTimings, 4, [typeCheckWeight]),
		browser: [
			...appBrowserShards({ browser, regressions }),
			...(screen
				? []
				: [
						{ lane: "journeys", browsers: "chromium" },
						{ lane: "performance", browsers: "chromium webkit" },
						{ lane: "live", browsers: "chromium" },
					]),
		],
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
