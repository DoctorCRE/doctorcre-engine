import { appendFileSync, globSync, readFileSync } from "node:fs";

export const engineFiles = () => globSync("engine/**/*.test.ts").sort();

export const browserFiles = () =>
	globSync(["test/*.test.mjs", "test/*.browser.ts"], { cwd: "app" })
		.filter((file) => !file.endsWith("-check.test.mjs"))
		.sort();

export function balance(files, milliseconds, count) {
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
		milliseconds: 0,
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
	const engineTimings = JSON.parse(
		readFileSync(new URL("./ci-engine-timings.json", import.meta.url), "utf8"),
	).milliseconds;
	const browserTimings = JSON.parse(
		readFileSync(
			new URL("../app/scripts/native-browser-timings.json", import.meta.url),
			"utf8",
		),
	).milliseconds;
	return {
		engine: balance(engine, engineTimings, 4),
		browser: [
			...balance(browser, browserTimings, 12).map((shard) => ({
				...shard,
				lane: "shard",
				browsers: "chromium webkit",
			})),
			{ lane: "journeys", browsers: "chromium" },
			{ lane: "performance", browsers: "chromium webkit" },
			{ lane: "live", browsers: "chromium" },
		],
	};
}

if (import.meta.main) {
	for (const [suite, include] of Object.entries(matrices())) {
		const output = `${suite}=${JSON.stringify({ include })}\n`;
		if (process.env.GITHUB_OUTPUT)
			appendFileSync(process.env.GITHUB_OUTPUT, output);
		else process.stdout.write(output);
	}
}
