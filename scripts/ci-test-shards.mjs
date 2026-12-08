import { spawnSync } from "node:child_process";
import { appendFileSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	changedFiles,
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

export const regressionFiles = (root = process.cwd()) =>
	globSync("tests/regressions/**/*.e2e.ts", { cwd: join(root, "app") }).sort();

export function balance(files, milliseconds, count, initialMilliseconds = []) {
	const measured = Object.values(milliseconds);
	const estimate = Math.max(
		1,
		Math.round(
			measured.reduce((sum, value) => sum + value, 0) / measured.length,
		) || 0,
	);
	const weights = files
		.toSorted()
		.map((file) => ({ file, ms: milliseconds[file] ?? estimate }))
		.sort((a, b) => b.ms - a.ms);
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
		regressions: regressionTimings,
	})) {
		if (
			!samples ||
			Object.values(samples).some((ms) => !Number.isSafeInteger(ms) || ms < 0)
		) {
			throw new Error(`Invalid ${lane} test timings`);
		}
	}
	return [
		...balance(browser, nativeTimings, 16).map((shard) => ({
			...shard,
			// Node queues whole files across two workers in the supplied order.
			wallMilliseconds: Math.max(
				...balance(shard.files, nativeTimings, 2).map(
					({ milliseconds }) => milliseconds,
				),
			),
			lane: "shard",
			browsers: "chromium webkit",
		})),
		...balance(regressions, regressionTimings, 8).map((shard) => ({
			...shard,
			wallMilliseconds: shard.milliseconds,
			lane: "regressions",
			browsers: "chromium",
		})),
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
		regressions: regressionFiles(),
	});
	const { engine, browser } = matrices(selected);
	const browserJobs = browser.filter(({ files }) => !files || files.length);
	const output =
		`app=${runApp(event, changes)}\n` +
		`run_engine=${runEngine(event, changes)}\n` +
		`engine=${JSON.stringify({ include: engine })}\n` +
		`browser=${JSON.stringify({ include: browserJobs })}\n`;
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(process.env.GITHUB_OUTPUT, output);
	else process.stdout.write(output);
}
