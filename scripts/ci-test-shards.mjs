import { appendFileSync, globSync, readFileSync } from "node:fs";
import { changedFiles, runApp, selectTests } from "./ci-test-selection.mjs";

export const engineFiles = () =>
	globSync("engine/**/*.test.ts")
		.filter(
			(file) =>
				!file.startsWith("engine/copy-") && !file.startsWith("engine/compare/"),
		)
		.sort();

export const browserFiles = () =>
	globSync(["test/*.test.mjs", "test/*.browser.ts"], { cwd: "app" })
		.filter((file) => !file.endsWith("-check.test.mjs"))
		.sort();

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

export function matrices(engine = engineFiles(), browser = browserFiles()) {
	const { milliseconds: engineTimings, typeCheckWeight } = JSON.parse(
		readFileSync(new URL("./ci-engine-timings.json", import.meta.url), "utf8"),
	);
	const browserTimings = JSON.parse(
		readFileSync(
			new URL("../app/scripts/native-browser-timings.json", import.meta.url),
			"utf8",
		),
	).milliseconds;
	return {
		engine: balance(engine, engineTimings, 4, [typeCheckWeight]),
		browser: [
			...balance(browser, browserTimings, 12).map((shard) => ({
				...shard,
				lane: "shard",
				browsers: "chromium webkit",
			})),
			{ lane: "journeys", browsers: "chromium" },
			...Array.from({ length: 4 }, (_, index) => ({
				lane: "regressions",
				shard: index + 1,
				total: 4,
				browsers: "chromium",
			})),
			{ lane: "performance", browsers: "chromium webkit" },
			{ lane: "live", browsers: "chromium" },
		],
	};
}

if (import.meta.main) {
	const event = process.env.GITHUB_EVENT_NAME;
	const changes = changedFiles(process.env.BASE_SHA);
	const selected = await selectTests({
		event,
		changes,
		engine: engineFiles(),
		browser: browserFiles(),
	});
	const { engine, browser } = matrices(selected.engine, selected.browser);
	const engineJobs = engine.filter(
		({ shard, files }) => shard === 1 || files.length,
	);
	const browserJobs = browser.filter(
		({ lane, files }) => lane !== "shard" || files.length,
	);
	const output =
		`app=${runApp(event, changes)}\n` +
		`engine=${JSON.stringify({ include: engineJobs })}\n` +
		`browser=${JSON.stringify({ include: browserJobs })}\n`;
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(process.env.GITHUB_OUTPUT, output);
	else process.stdout.write(output);
}
